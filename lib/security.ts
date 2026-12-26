const NO_STORE = { "Cache-Control": "private, no-store" };

export function checkSameOrigin(request: Request): Response | null {
  const host = request.headers.get("host")?.trim().toLowerCase();
  const origin = request.headers.get("origin")?.trim().toLowerCase();
  if (!host || !origin) {
    return Response.json({ error: "跨站请求被拒绝。" }, { status: 403, headers: NO_STORE });
  }
  if (origin !== `http://${host}` && origin !== `https://${host}`) {
    return Response.json({ error: "跨站请求被拒绝。" }, { status: 403, headers: NO_STORE });
  }
  return null;
}
