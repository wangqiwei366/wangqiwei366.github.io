const allowedRoutes = new Map([
  ["/comments", ["GET", "POST", "DELETE"]],
  ["/auth/register", ["POST"]],
  ["/auth/login", ["POST"]],
  ["/auth/logout", ["POST"]],
  ["/auth/me", ["GET"]],
]);

function reject(status, error, headers) {
  return Response.json({ ok: false, error }, { status, headers });
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const methods = allowedRoutes.get(url.pathname);
    const headers = new Headers({
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "no-store",
    });
    if (!methods) return reject(404, "没有这个接口", headers);

    const allowedMethods = [...methods, "OPTIONS"].join(", ");
    if (request.method === "OPTIONS") {
      headers.set("Access-Control-Allow-Methods", allowedMethods);
      headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
      headers.set("Access-Control-Max-Age", "600");
      const requested = request.headers.get("Access-Control-Request-Method");
      if (requested && !methods.includes(requested)) return reject(405, "不支持该请求方法", headers);
      return new Response(null, { status: 204, headers });
    }
    if (!methods.includes(request.method)) {
      headers.set("Allow", allowedMethods);
      return reject(405, "不支持该请求方法", headers);
    }

    const forwarded = new Headers();
    for (const name of ["Authorization", "Content-Type"]) {
      const value = request.headers.get(name);
      if (value) forwarded.set(name, value);
    }
    try {
      const upstream = await env.COMMENTS.fetch("https://comments.internal" + url.pathname + url.search, {
        method: request.method,
        headers: forwarded,
        body: request.body,
        redirect: "manual",
      });
      headers.set("Content-Type", "application/json; charset=utf-8");
      return new Response(upstream.body, { status: upstream.status, headers });
    } catch {
      return reject(503, "暂时无法连接评论服务，请稍后重试", headers);
    }
  },
};
