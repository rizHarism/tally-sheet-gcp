export default async function handler(req, res) {
  const gasUrl = process.env.GAS_API_URL;
  const secretKey = process.env.API_SECRET_KEY;

  if (!gasUrl || !secretKey) {
    return res.status(500).json({
      error: "Server environment variables (GAS_API_URL / API_SECRET_KEY) belum dikonfigurasi.",
    });
  }

  try {
    if (req.method === "GET") {
      const url = new URL(gasUrl);
      for (const [k, v] of Object.entries(req.query || {})) {
        if (k !== "key" && v !== undefined) {
          url.searchParams.set(k, String(v));
        }
      }
      url.searchParams.set("key", secretKey);

      const upstream = await fetch(url.toString(), {
        method: "GET",
        redirect: "follow",
      });
      const text = await upstream.text();
      return sendUpstreamResponse(res, upstream.status, text);
    }

    if (req.method === "POST") {
      let bodyObj = req.body;
      if (typeof bodyObj === "string") {
        bodyObj = bodyObj ? JSON.parse(bodyObj) : {};
      }
      if (!bodyObj || typeof bodyObj !== "object") {
        bodyObj = {};
      }

      const payload = { ...bodyObj, secretKey };

      const upstream = await fetch(gasUrl, {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify(payload),
        redirect: "follow",
      });
      const text = await upstream.text();
      return sendUpstreamResponse(res, upstream.status, text);
    }

    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ error: `Method ${req.method} tidak didukung.` });
  } catch (err) {
    return res.status(502).json({
      error: "Gagal menghubungi server Google Apps Script: " + err.message,
    });
  }
}

function sendUpstreamResponse(res, status, text) {
  try {
    const json = JSON.parse(text);
    return res.status(status).json(json);
  } catch {
    return res.status(status).send(text);
  }
}
