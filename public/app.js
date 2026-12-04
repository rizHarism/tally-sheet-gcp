// =========================================================================
// KONFIGURASI UTAMA: Endpoint Proxy Same-Origin Vercel (/api/proxy)
// =========================================================================
const API_URL = "/api/proxy";

function sanitizePathPart(name, fallback) {
  const cleaned = String(name || "")
    .trim()
    .replace(/[\\/:*?"<>|]/g, "_")
    .replace(/\s+/g, " ");
  return cleaned || fallback;
}

// Inisialisasi IndexedDB menggunakan Dexie.js
const db = new Dexie("TallyGcpOfflineDB");
db.version(1).stores({
  pointsCache: "ID, No_Titik, Status",
  syncQueue: "++queueId, pointId, No_Titik, syncStatus",
});

let allPoints = [];
let pendingMap = {};
let selectedPoint = null;
let imageStore = {};
let isSyncing = false;
const thumbnailCache = {};

const sketsaKeys = ["Sketsa_Detil", "Sketsa_Umum"];
const controllerKeys = ["Screenshot_Controller", "Photo_Screen_Controller"];
const lapanganKeys = [
  "Foto_Jauh",
  "Foto_Dekat",
  "Foto_Utara",
  "Foto_Timur",
  "Foto_Selatan",
  "Foto_Barat",
];

const imageKeys = [...sketsaKeys, ...controllerKeys, ...lapanganKeys];

const imageLabels = {
  Sketsa_Detil: "Sketsa Detil",
  Sketsa_Umum: "Sketsa Umum",
  Screenshot_Controller: "Screenshot Controller",
  Photo_Screen_Controller: "Photo Screen Controller",
  Foto_Jauh: "Foto Jarak Jauh",
  Foto_Dekat: "Foto Jarak Dekat",
  Foto_Utara: "Foto Arah Utara",
  Foto_Timur: "Foto Arah Timur",
  Foto_Selatan: "Foto Arah Selatan",
  Foto_Barat: "Foto Arah Barat",
};

function countFilledKeys(pt, keys) {
  return keys.filter((k) => Boolean(String(pt?.[k] || "").trim())).length;
}

function getPointCompleteness(pt) {
  const hasNoTitik = Boolean(String(pt?.No_Titik || "").trim());
  const hasNorthing = Boolean(String(pt?.Northing || "").trim());
  const hasEasting = Boolean(String(pt?.Easting || "").trim());
  const isFormFilled = hasNoTitik && hasNorthing && hasEasting;

  const sketsaCount = countFilledKeys(pt, sketsaKeys);
  const controllerCount = countFilledKeys(pt, controllerKeys);
  const lapanganCount = countFilledKeys(pt, lapanganKeys);
  const docCount = sketsaCount + controllerCount + lapanganCount;
  const isDocFilled = docCount > 0;

  let derivedStatus = "Belum Survey";
  if (isFormFilled && isDocFilled) {
    derivedStatus = "Sudah Survey";
  } else if (isFormFilled || isDocFilled) {
    derivedStatus = "Belum Lengkap";
  }

  return {
    isFormFilled,
    isDocFilled,
    sketsaCount,
    controllerCount,
    lapanganCount,
    docCount,
    totalDocs: imageKeys.length,
    derivedStatus,
  };
}

function setFormPreviewState(key, { src = "", loading = false } = {}) {
  const imgEl = document.getElementById("prev_" + key);
  const emptyEl = document.getElementById("empty_prev_" + key);
  const loaderEl = document.getElementById("loader_prev_" + key);
  const removeBtn = document.getElementById("remove_prev_" + key);
  if (!imgEl || !emptyEl || !loaderEl) return;

  loaderEl.style.display = loading ? "flex" : "none";
  if (removeBtn) {
    removeBtn.style.display = src && !loading ? "flex" : "none";
  }
  if (src) {
    imgEl.src = src;
    imgEl.style.display = "block";
    emptyEl.style.display = "none";
  } else {
    imgEl.removeAttribute("src");
    imgEl.style.display = "none";
    emptyEl.style.display = loading ? "none" : "block";
  }
}

function openImageModal(src, title) {
  if (!src) return;
  const modal = document.getElementById("imagePreviewModal");
  const modalImg = document.getElementById("imageModalImg");
  const modalTitle = document.getElementById("imageModalTitle");
  if (!modal || !modalImg || !modalTitle) return;

  modalImg.src = src;
  modalTitle.innerText = title || "Preview Gambar";
  modal.classList.add("show");
  document.body.style.overflow = "hidden";
}

function openImageModalFromElement(imgEl, title) {
  if (!imgEl) return;
  const src = imgEl.getAttribute("src") || imgEl.src || "";
  if (src) openImageModal(src, title || imgEl.alt || "Preview Gambar");
}

function closeImageModal() {
  const modal = document.getElementById("imagePreviewModal");
  const modalImg = document.getElementById("imageModalImg");
  if (!modal) return;

  modal.classList.remove("show");
  if (modalImg) modalImg.removeAttribute("src");
  document.body.style.overflow = "";
}

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closeImageModal();
  }
});

async function fetchMissingThumbnails(pathsMap) {
  const result = {};
  const toFetch = {};

  Object.entries(pathsMap || {}).forEach(([key, path]) => {
    if (!path) return;
    if (path.startsWith("data:image")) {
      result[key] = path;
    } else if (thumbnailCache[path]) {
      result[key] = thumbnailCache[path];
    } else {
      toFetch[key] = path;
    }
  });

  if (Object.keys(toFetch).length > 0 && navigator.onLine) {
    const res = await fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "getImages", paths: toFetch }),
    });
    if (!res.ok) throw new Error(`HTTP Error ${res.status}`);
    const fetched = await res.json();
    if (fetched.error) throw new Error(fetched.error);

    Object.entries(toFetch).forEach(([key, path]) => {
      if (fetched[key]) {
        thumbnailCache[path] = fetched[key];
        result[key] = fetched[key];
      }
    });
  }

  return result;
}

// Registrasi Service Worker & Inisialisasi Awal
window.addEventListener("load", async () => {
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(console.error);
  }
  updateNetworkBadge();
  await loadData();
  processSyncQueue(); // Jalankan background sync jika masih ada antrean tertunda
});

// Pantau perubahan status sinyal online/offline secara real-time
window.addEventListener("online", () => {
  updateNetworkBadge();
  processSyncQueue();
});
window.addEventListener("offline", updateNetworkBadge);

function updateNetworkBadge() {
  const badge = document.getElementById("netStatusBadge");
  if (!badge) return;
  if (navigator.onLine) {
    badge.className = "badge bg-success ms-1";
    badge.innerText = "● Online";
  } else {
    badge.className = "badge bg-warning text-dark ms-1";
    badge.innerText = "● Offline Mode";
  }
}

// ==================== 1. LOAD & MERGE DATA (GAS API + LOKAL) ====================
async function loadData() {
  showLoader("Memuat daftar titik survey...");
  try {
    if (navigator.onLine) {
      const res = await fetch(API_URL);
      if (res.ok) {
        const serverPoints = await res.json();
        if (Array.isArray(serverPoints)) {
          await db.pointsCache.clear();
          if (serverPoints.length > 0) {
            await db.pointsCache.bulkPut(serverPoints);
          }
        }
      }
    }
  } catch (err) {
    console.warn(
      "Gagal mengambil data dari Apps Script, menggunakan cache lokal:",
      err,
    );
  }

  await refreshListFromLocal(true);
  showList();
}

async function refreshListFromLocal(initialRender = false) {
  const cachedPoints = await db.pointsCache.toArray();
  const queueItems = await db.syncQueue.toArray();

  pendingMap = {};
  const mergedMap = new Map();

  cachedPoints.forEach((pt) => {
    const key = pt.ID || pt.No_Titik;
    mergedMap.set(key, pt);
  });

  // Gabungkan data lokal yang masih mengantre upload agar statusnya langsung muncul di UI
  queueItems.forEach((q) => {
    const key = q.payload.ID || q.payload.No_Titik;
    pendingMap[key] = q;
    const existing = mergedMap.get(key) || {};
    mergedMap.set(key, { ...existing, ...q.payload, Status: "Menunggu Sync" });
  });

  allPoints = Array.from(mergedMap.values());
  if (initialRender) {
    renderList(allPoints);
  } else {
    filterList();
  }
}

// ==================== 2. SIMPAN LOKAL INSTAN (ZERO-WAIT) ====================
async function submitForm(e) {
  e.preventDefault();

  const pointId =
    document.getElementById("pointId").value || "GCP_" + Date.now();
  const payload = {
    rowIndex: document.getElementById("rowIndex").value,
    ID: pointId,
    No_Titik: document.getElementById("No_Titik").value.trim(),
    Nama_Setempat: document.getElementById("Nama_Setempat").value.trim(),
    Desa_Kel: document.getElementById("Desa_Kel").value.trim(),
    Kecamatan: document.getElementById("Kecamatan").value.trim(),
    Kota_Kab: document.getElementById("Kota_Kab").value.trim(),
    Provinsi: document.getElementById("Provinsi").value.trim(),
    Datum: document.getElementById("Datum").value.trim(),
    Zona: document.getElementById("Zona").value.trim(),
    Northing: document.getElementById("Northing").value.trim(),
    Easting: document.getElementById("Easting").value.trim(),
    Lintang: document.getElementById("Lintang").value.trim(),
    Bujur: document.getElementById("Bujur").value.trim(),
    Tinggi_Ellipsoid: document.getElementById("Tinggi_Ellipsoid").value.trim(),
    Tinggi_Orthometrik: document
      .getElementById("Tinggi_Orthometrik")
      .value.trim(),
    Receiver_Model: document.getElementById("Receiver_Model").value.trim(),
    Receiver_SN: document.getElementById("Receiver_SN").value.trim(),
    Tinggi_Antena: document.getElementById("Tinggi_Antena").value.trim(),
    Antenna_Model: document.getElementById("Antenna_Model").value.trim(),
    Antenna_SN: document.getElementById("Antenna_SN").value.trim(),
    Uraian_Lokasi: document.getElementById("Uraian_Lokasi").value.trim(),
    Kenampakan_Menonjol: document
      .getElementById("Kenampakan_Menonjol")
      .value.trim(),
    Jalan_Ke_Lokasi: document.getElementById("Jalan_Ke_Lokasi").value.trim(),
    Transportasi_Akomodasi: document
      .getElementById("Transportasi_Akomodasi")
      .value.trim(),
    Surveyor: document.getElementById("Surveyor").value.trim(),
    Waktu_Update: new Date().toLocaleString("sv-SE", {
      timeZone: "Asia/Jakarta",
    }),
  };

  imageKeys.forEach((k) => {
    payload[k] = imageStore[k] || "";
  });

  // Simpan atau perbarui di antrean lokal IndexedDB
  const existingQueue = await db.syncQueue
    .where("pointId")
    .equals(pointId)
    .first();
  if (existingQueue) {
    await db.syncQueue.update(existingQueue.queueId, {
      No_Titik: payload.No_Titik,
      syncStatus: "pending",
      payload,
    });
  } else {
    await db.syncQueue.add({
      pointId,
      No_Titik: payload.No_Titik,
      syncStatus: "pending",
      payload,
    });
  }

  // Langsung tampilkan list tanpa menunggu upload selesai (< 0.2 detik)
  await refreshListFromLocal(true);
  showList();

  // Jalankan upload di background
  processSyncQueue();
}

// ==================== 3. BACKGROUND SYNC WORKER (PARALEL 3 FOTO) ====================
async function processSyncQueue() {
  if (isSyncing || !navigator.onLine) return;

  const queueList = await db.syncQueue.toArray();
  if (queueList.length === 0) {
    updateSyncBanner("");
    return;
  }

  isSyncing = true;

  for (const item of queueList) {
    if (!navigator.onLine) break;

    try {
      const payload = item.payload;
      const keysToUpload = imageKeys.filter(
        (k) => payload[k] && payload[k].startsWith("data:image"),
      );
      const totalImages = keysToUpload.length;
      let uploadedCount = 0;

      updateSyncBanner(
        `Mengunggah ${payload.No_Titik} (${uploadedCount}/${totalImages} foto)...`,
      );

      // Upload paralel per batch (3 foto sekaligus) ke Apps Script
      const CONCURRENCY = 3;
      for (let i = 0; i < keysToUpload.length; i += CONCURRENCY) {
        if (!navigator.onLine)
          throw new Error("Sinyal terputus saat mengunggah foto");

        const batch = keysToUpload.slice(i, i + CONCURRENCY);
        await Promise.all(
          batch.map(async (key) => {
            const folderName = sanitizePathPart(
              payload.No_Titik,
              "TANPA_TITIK",
            );
            const fileName = `${folderName}_${key}.jpg`;
            const res = await fetch(API_URL, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "upload",
                base64: payload[key],
                fileName: fileName,
                noTitik: payload.No_Titik,
              }),
            });

            if (!res.ok)
              throw new Error(`HTTP Error ${res.status} saat upload ${key}`);
            const data = await res.json();
            if (data.error) throw new Error(data.error);

            // Simpan base64 ke thumbnailCache & ganti dengan pure path (contoh: GCP-01/GCP-01_Foto_Utara.jpg)
            const newPath = data.path || data.fileId;
            if (newPath && payload[key]?.startsWith("data:image")) {
              thumbnailCache[newPath] = payload[key];
            }
            payload[key] = newPath;
            uploadedCount++;
            updateSyncBanner(
              `Mengunggah ${payload.No_Titik} (${uploadedCount}/${totalImages} foto)...`,
            );
          }),
        );

        // Simpan checkpoint ke IndexedDB setiap selesai 1 batch (3 foto)
        await db.syncQueue.update(item.queueId, { payload });
      }

      // Kirim seluruh data teks + pure path foto ke Google Sheets
      updateSyncBanner(`Menyimpan data ${payload.No_Titik} ke Spreadsheet...`);
      const saveRes = await fetch(API_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          data: payload,
        }),
      });

      if (!saveRes.ok)
        throw new Error(`HTTP Error ${saveRes.status} saat simpan data`);
      const saveJson = await saveRes.json();
      if (saveJson.error) throw new Error(saveJson.error);

      // Hapus dari antrean lokal & update status lokal sesuai kelengkapan data
      await db.syncQueue.delete(item.queueId);
      payload.Status = getPointCompleteness(payload).derivedStatus;
      await db.pointsCache.put(payload);

      if (document.getElementById("listView").style.display === "block") {
        await refreshListFromLocal(false);
      }
    } catch (err) {
      console.warn(`Sync tertunda untuk ${item.No_Titik}:`, err.message);
      break;
    }
  }

  isSyncing = false;
  const remaining = await db.syncQueue.count();

  if (remaining === 0) {
    updateSyncBanner("");
    // Refresh silent dari server agar rowIndex terbaru selalu sinkron
    if (navigator.onLine) {
      try {
        const res = await fetch(API_URL);
        if (res.ok) {
          const serverPoints = await res.json();
          if (Array.isArray(serverPoints) && serverPoints.length > 0) {
            await db.pointsCache.clear();
            await db.pointsCache.bulkPut(serverPoints);
            if (document.getElementById("listView").style.display === "block") {
              await refreshListFromLocal(false);
            }
          }
        }
      } catch (e) {
        console.warn("Silent refresh dilewati:", e);
      }
    }
  } else {
    updateSyncBanner(
      `⚠️ ${remaining} titik menunggu sinyal untuk sinkronisasi otomatis.`,
    );
  }
}

function updateSyncBanner(text) {
  const banner = document.getElementById("bgSyncBanner");
  if (!banner) return;
  if (!text) {
    banner.style.display = "none";
  } else {
    banner.style.display = "block";
    document.getElementById("bgSyncText").innerText = text;
  }
}

// ==================== 4. NAVIGASI & RENDER UI ====================
function showLoader(msg) {
  document.getElementById("loaderText").innerText = msg;
  document.getElementById("loader").style.display = "block";
  document.getElementById("listView").style.display = "none";
  document.getElementById("detailView").style.display = "none";
  document.getElementById("formView").style.display = "none";
}

function showList() {
  document.getElementById("loader").style.display = "none";
  document.getElementById("listView").style.display = "block";
  document.getElementById("detailView").style.display = "none";
  document.getElementById("formView").style.display = "none";
  document.getElementById("btnNewPoint").style.display = "inline-block";
}

function renderList(points) {
  const container = document.getElementById("pointsContainer");
  container.innerHTML = "";

  let doneCount = 0;
  let incompleteCount = 0;
  let pendingCount = 0;
  allPoints.forEach((p) => {
    const { derivedStatus } = getPointCompleteness(p);
    if (derivedStatus === "Sudah Survey") doneCount++;
    else if (derivedStatus === "Belum Lengkap") incompleteCount++;
    else pendingCount++;
  });

  document.getElementById("statTotal").innerText = allPoints.length;
  document.getElementById("statDone").innerText = doneCount;
  document.getElementById("statIncomplete").innerText = incompleteCount;
  document.getElementById("statPending").innerText = pendingCount;

  if (points.length === 0) {
    container.innerHTML =
      '<div class="alert alert-info text-center">Tidak ada data titik yang sesuai.</div>';
    return;
  }

  points.forEach((pt) => {
    const {
      isFormFilled,
      sketsaCount,
      controllerCount,
      lapanganCount,
      derivedStatus,
    } = getPointCompleteness(pt);
    const isQueued = pt.Status === "Menunggu Sync";

    let badgeClass = "bg-danger";
    let badgeStyle = "";
    let statusText = "Belum Survey";
    let cardBorder = "";
    let actionLabel = "Isi Survey ›";

    if (isQueued) {
      badgeClass = "bg-warning text-dark";
      statusText = "⏳ Antre Upload";
      cardBorder = "queued";
      actionLabel = "Lihat / Print ›";
    } else if (derivedStatus === "Sudah Survey") {
      badgeClass = "bg-success";
      statusText = "Sudah Survey";
      cardBorder = "done";
      actionLabel = "Lihat / Print ›";
    } else if (derivedStatus === "Belum Lengkap") {
      badgeClass = "text-white";
      badgeStyle = "background-color:#fd7e14;";
      statusText = "Belum Lengkap";
      cardBorder = "incomplete";
      actionLabel = "Lengkapi / Detail ›";
    }

    const formLabel = isFormFilled
      ? '<span class="text-success fw-semibold">Form: Terisi</span>'
      : '<span class="text-danger fw-semibold">Form: Belum</span>';
    const docSummary = [
      `<span class="${sketsaCount > 0 ? "text-success fw-semibold" : "text-danger"}">Sketsa: ${sketsaCount}/2</span>`,
      `<span class="${controllerCount > 0 ? "text-success fw-semibold" : "text-danger"}">Controller: ${controllerCount}/2</span>`,
      `<span class="${lapanganCount > 0 ? "text-success fw-semibold" : "text-danger"}">Foto Lapangan: ${lapanganCount}/6</span>`,
    ].join(' <span class="text-danger">•</span> ');

    const card = document.createElement("div");
    card.className = `card card-point ${cardBorder} mb-2 shadow-sm`;
    card.onclick = () => {
      if (isQueued || derivedStatus !== "Belum Survey") openDetail(pt);
      else openForm(pt);
    };

    card.innerHTML = `
      <div class="card-body py-2 px-3 d-flex justify-content-between align-items-center">
        <div>
          <div class="fw-bold text-dark">${pt.No_Titik || "Tanpa Nomor"} <span class="text-muted fw-normal small">(${pt.Nama_Setempat || "-"})</span></div>
          <div class="small text-muted">Kel. ${pt.Desa_Kel || "-"}, Kec. ${pt.Kecamatan || "-"}</div>
          <div class="small mt-1">${formLabel} <span class="text-muted mx-1">•</span> ${docSummary}</div>
          ${isQueued || derivedStatus !== "Belum Survey" ? `<div class="small text-secondary mt-1">Surveyor: ${pt.Surveyor || "-"} • ${pt.Waktu_Update || ""}</div>` : ""}
        </div>
        <div class="text-end ms-2">
          <span class="badge ${badgeClass}" style="${badgeStyle}">${statusText}</span>
          <div class="small text-primary mt-1 fw-semibold">${actionLabel}</div>
        </div>
      </div>
    `;
    container.appendChild(card);
  });
}

function filterList() {
  const q = document.getElementById("searchInput").value.toLowerCase();
  const status = document.getElementById("statusFilter").value;

  const filtered = allPoints.filter((p) => {
    const matchText = (
      p.No_Titik +
      " " +
      p.Nama_Setempat +
      " " +
      p.Desa_Kel +
      " " +
      p.Kecamatan
    )
      .toLowerCase()
      .includes(q);
    const { derivedStatus } = getPointCompleteness(p);
    const matchStatus = status === "ALL" || derivedStatus === status;
    return matchText && matchStatus;
  });
  renderList(filtered);
}

function openDetail(pt) {
  selectedPoint = pt;
  document.getElementById("listView").style.display = "none";
  document.getElementById("formView").style.display = "none";
  document.getElementById("detailView").style.display = "block";
  document.getElementById("btnNewPoint").style.display = "none";

  const { derivedStatus } = getPointCompleteness(pt);
  const statusBadge = document.getElementById("detStatus");
  statusBadge.style.backgroundColor = "";
  if (pt.Status === "Menunggu Sync") {
    statusBadge.className = "badge bg-warning text-dark";
    statusBadge.innerText = "⏳ Tersimpan Lokal (Antre Upload)";
  } else if (derivedStatus === "Sudah Survey") {
    statusBadge.className = "badge bg-success";
    statusBadge.innerText = "✓ Sudah Survey";
  } else if (derivedStatus === "Belum Lengkap") {
    statusBadge.className = "badge text-white";
    statusBadge.style.backgroundColor = "#fd7e14";
    statusBadge.innerText = "⚠️ Belum Lengkap";
  } else {
    statusBadge.className = "badge bg-danger";
    statusBadge.innerText = "Belum Survey";
  }

  document.getElementById("detNoTitik").innerText =
    `${pt.No_Titik} - ${pt.Nama_Setempat || ""}`;

  const pathsToFetch = {};
  const thumbCardsHtml = imageKeys
    .map((k) => {
      const val = String(pt[k] || "").trim();
      const label = imageLabels[k] || k;
      let bodyHtml = `<div class="img-preview-empty">Belum ada ${label}</div>`;

      if (val) {
        if (val.startsWith("data:image")) {
          bodyHtml = `<img src="${val}" class="detail-thumb-img" alt="${label}" onclick="openImageModalFromElement(this, '${label}')">`;
        } else if (thumbnailCache[val]) {
          bodyHtml = `<img src="${thumbnailCache[val]}" class="detail-thumb-img" alt="${label}" onclick="openImageModalFromElement(this, '${label}')">`;
        } else {
          pathsToFetch[k] = val;
          bodyHtml = `
            <div class="d-flex flex-column align-items-center justify-content-center text-muted" id="det_thumb_slot_${k}">
              <div class="spinner-border spinner-border-sm text-primary" role="status"></div>
              <span class="small mt-1">Memuat foto...</span>
            </div>
          `;
        }
      }

      return `
        <div class="col-6 col-md-3">
          <div class="detail-thumb-card">
            <div class="detail-thumb-box" id="det_thumb_box_${k}">
              ${bodyHtml}
            </div>
            <div class="detail-thumb-label">${label}</div>
          </div>
        </div>
      `;
    })
    .join("");

  document.getElementById("detailContent").innerHTML = `
    <table class="table table-sm table-bordered small">
      <tr><th width="35%">Desa/Kel - Kecamatan</th><td>${pt.Desa_Kel || "-"}, ${pt.Kecamatan || "-"}</td></tr>
      <tr><th>Koordinat UTM (${pt.Zona || "-"})</th><td>N: ${pt.Northing || "-"} | E: ${pt.Easting || "-"}</td></tr>
      <tr><th>Koordinat Geodetik</th><td>Lat: ${pt.Lintang || "-"} | Lon: ${pt.Bujur || "-"}</td></tr>
      <tr><th>Tinggi (Ellip / Ortho)</th><td>${pt.Tinggi_Ellipsoid || "-"} m / ${pt.Tinggi_Orthometrik || "-"} m</td></tr>
      <tr><th>Receiver / Antena</th><td>${pt.Receiver_Model || "-"} (SN: ${pt.Receiver_SN || "-"}) / T. Antena: ${pt.Tinggi_Antena || "-"} m</td></tr>
      <tr><th>Uraian Lokasi</th><td>${pt.Uraian_Lokasi || "-"}</td></tr>
      <tr><th>Kenampakan Menonjol</th><td>${pt.Kenampakan_Menonjol || "-"}</td></tr>
      <tr><th>Surveyor & Waktu</th><td>${pt.Surveyor || "-"} (${pt.Waktu_Update || "-"})</td></tr>
    </table>
    <div class="mt-3 mb-3">
      <div class="fw-bold small mb-2 text-secondary">Dokumentasi & Sketsa</div>
      <div class="row g-2">${thumbCardsHtml}</div>
    </div>
    <div class="alert alert-light border small mb-0">
      Klik tombol <b>Print / Simpan PDF</b> di kanan atas untuk mengunduh lembar deskripsi lengkap 2 halaman beserta sketsa, Screenshot controller, dan 6 foto dokumentasi.
    </div>
  `;

  if (Object.keys(pathsToFetch).length > 0) {
    if (!navigator.onLine) {
      Object.keys(pathsToFetch).forEach((k) => {
        const box = document.getElementById(`det_thumb_box_${k}`);
        if (box)
          box.innerHTML = `<div class="img-preview-empty">Offline (foto di Drive)</div>`;
      });
    } else {
      fetchMissingThumbnails(pathsToFetch)
        .then((thumbMap) => {
          if (selectedPoint !== pt) return;
          Object.keys(pathsToFetch).forEach((k) => {
            const box = document.getElementById(`det_thumb_box_${k}`);
            if (!box) return;
            const label = imageLabels[k] || k;
            if (thumbMap[k]) {
              box.innerHTML = `<img src="${thumbMap[k]}" class="detail-thumb-img" alt="${label}" onclick="openImageModalFromElement(this, '${label}')">`;
            } else {
              box.innerHTML = `<div class="img-preview-empty">Gagal memuat ${label}</div>`;
            }
          });
        })
        .catch(() => {
          if (selectedPoint !== pt) return;
          Object.keys(pathsToFetch).forEach((k) => {
            const box = document.getElementById(`det_thumb_box_${k}`);
            if (box)
              box.innerHTML = `<div class="img-preview-empty">Gagal memuat foto</div>`;
          });
        });
    }
  }
}

function editCurrentDetail() {
  if (selectedPoint) openForm(selectedPoint);
}

function openForm(pt) {
  selectedPoint = pt;
  imageStore = {};
  document.getElementById("gcpForm").reset();
  imageKeys.forEach((k) => {
    const fileInput = document.getElementById("file_" + k);
    if (fileInput) fileInput.value = "";
    setFormPreviewState(k, { src: "", loading: false });
  });

  document.getElementById("listView").style.display = "none";
  document.getElementById("detailView").style.display = "none";
  document.getElementById("formView").style.display = "block";
  document.getElementById("btnNewPoint").style.display = "none";

  if (pt) {
    document.getElementById("formTitle").innerText =
      `Input Survey: ${pt.No_Titik}`;
    document.getElementById("rowIndex").value = pt.rowIndex || "";
    document.getElementById("pointId").value = pt.ID || "";

    const fields = [
      "No_Titik",
      "Nama_Setempat",
      "Desa_Kel",
      "Kecamatan",
      "Kota_Kab",
      "Provinsi",
      "Datum",
      "Zona",
      "Northing",
      "Easting",
      "Lintang",
      "Bujur",
      "Tinggi_Ellipsoid",
      "Tinggi_Orthometrik",
      "Receiver_Model",
      "Receiver_SN",
      "Tinggi_Antena",
      "Antenna_Model",
      "Antenna_SN",
      "Uraian_Lokasi",
      "Kenampakan_Menonjol",
      "Jalan_Ke_Lokasi",
      "Transportasi_Akomodasi",
      "Surveyor",
    ];
    fields.forEach((f) => {
      if (document.getElementById(f) && pt[f])
        document.getElementById(f).value = pt[f];
    });

    const pathsToPreview = {};
    imageKeys.forEach((k) => {
      if (pt[k]) {
        imageStore[k] = pt[k];
        if (pt[k].startsWith("data:image")) {
          setFormPreviewState(k, { src: pt[k], loading: false });
        } else if (thumbnailCache[pt[k]]) {
          setFormPreviewState(k, {
            src: thumbnailCache[pt[k]],
            loading: false,
          });
        } else {
          pathsToPreview[k] = pt[k];
          setFormPreviewState(k, { src: "", loading: navigator.onLine });
        }
      }
    });

    if (Object.keys(pathsToPreview).length > 0 && navigator.onLine) {
      fetchMissingThumbnails(pathsToPreview)
        .then((thumbMap) => {
          Object.keys(pathsToPreview).forEach((k) => {
            if (imageStore[k] === pathsToPreview[k]) {
              setFormPreviewState(k, {
                src: thumbMap[k] || "",
                loading: false,
              });
            }
          });
        })
        .catch(() => {
          Object.keys(pathsToPreview).forEach((k) => {
            if (imageStore[k] === pathsToPreview[k]) {
              setFormPreviewState(k, { src: "", loading: false });
            }
          });
        });
    }
  } else {
    document.getElementById("formTitle").innerText = "Tambah Titik GCP Baru";
    document.getElementById("rowIndex").value = "";
    document.getElementById("pointId").value = "";
  }
  window.scrollTo(0, 0);
}

// Kompresi otomatis gambar di browser sebelum disimpan ke IndexedDB
function handleImageUpload(input, key) {
  const file = input.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function (e) {
    const img = new Image();
    img.onload = function () {
      const canvas = document.createElement("canvas");
      const MAX_WIDTH = 1200;
      let width = img.width;
      let height = img.height;

      if (width > MAX_WIDTH) {
        height *= MAX_WIDTH / width;
        width = MAX_WIDTH;
      }
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      ctx.drawImage(img, 0, 0, width, height);

      const compressedBase64 = canvas.toDataURL("image/jpeg", 0.8);
      imageStore[key] = compressedBase64;
      setFormPreviewState(key, { src: compressedBase64, loading: false });
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

function removeFormImage(event, key) {
  if (event) event.stopPropagation();
  const label = imageLabels[key] || key;
  if (!confirm(`Hapus gambar ${label}?`)) return;

  imageStore[key] = "";
  const fileInput = document.getElementById("file_" + key);
  if (fileInput) fileInput.value = "";
  setFormPreviewState(key, { src: "", loading: false });
}

// ==================== 5. PRINT PDF 2 HALAMAN (AMAN UNTUK SHARED DRIVE) ====================
async function prepareAndPrintPDF() {
  if (!selectedPoint) return;

  const pt = selectedPoint;
  const textIds = [
    "No_Titik",
    "Nama_Setempat",
    "Desa_Kel",
    "Kecamatan",
    "Kota_Kab",
    "Provinsi",
    "Datum",
    "Zona",
    "Northing",
    "Easting",
    "Lintang",
    "Bujur",
    "Tinggi_Ellipsoid",
    "Tinggi_Orthometrik",
    "Receiver_Model",
    "Receiver_SN",
    "Tinggi_Antena",
    "Antenna_Model",
    "Antenna_SN",
    "Uraian_Lokasi",
    "Kenampakan_Menonjol",
    "Jalan_Ke_Lokasi",
    "Transportasi_Akomodasi",
  ];

  textIds.forEach((id) => {
    const el = document.getElementById("p_" + id);
    if (el) el.innerText = pt[id] || "";
  });

  document.getElementById("p_Header_Titik").innerText =
    `${pt.No_Titik} / ${pt.Nama_Setempat}`;
  document.getElementById("p2_No_Titik").innerText = pt.No_Titik || "";
  document.getElementById("p2_Nama_Setempat").innerText =
    pt.Nama_Setempat || "";
  document.getElementById("p2_Desa_Kel").innerText = pt.Desa_Kel || "";
  document.getElementById("p2_Kecamatan").innerText = pt.Kecamatan || "";
  document.getElementById("p2_Kota_Kab").innerText = pt.Kota_Kab || "";
  document.getElementById("p2_Provinsi").innerText = pt.Provinsi || "";
  document.getElementById("p2_Header_Titik").innerText =
    `${pt.No_Titik} / ${pt.Nama_Setempat}`;

  // Kumpulkan pure path Drive yang perlu diambil thumbnail-nya (jika foto sudah terunggah ke Shared Drive)
  const pathsToFetch = {};
  let needFetchFromDrive = false;

  imageKeys.forEach((k) => {
    const val = pt[k] || "";
    const imgEl = document.getElementById("p_img_" + k);
    if (!val) {
      if (imgEl) imgEl.src = "";
    } else if (val.startsWith("data:image")) {
      if (imgEl) imgEl.src = val;
    } else if (thumbnailCache[val]) {
      if (imgEl) imgEl.src = thumbnailCache[val];
    } else {
      pathsToFetch[k] = val;
      needFetchFromDrive = true;
    }
  });

  if (needFetchFromDrive && navigator.onLine) {
    showLoader("Memuat thumbnail foto dari Shared Drive untuk PDF...");
    try {
      const base64Map = await fetchMissingThumbnails(pathsToFetch);
      Object.keys(pathsToFetch).forEach((k) => {
        const imgEl = document.getElementById("p_img_" + k);
        if (imgEl) imgEl.src = base64Map[k] || "";
      });
    } catch (err) {
      alert("Gagal memuat sebagian foto dari Shared Drive: " + err.message);
    }
    document.getElementById("loader").style.display = "none";
    document.getElementById("detailView").style.display = "block";
  }

  setTimeout(() => {
    window.print();
  }, 400);
}
