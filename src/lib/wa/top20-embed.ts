import { NextResponse } from "next/server";

/**
 * The homepage frames the Top 20 carousel the current site frames:
 * https://top20.whiskyadvocate.com/embed?theme=shopify. That page only allows
 * whiskyadvocate.com to frame it, and its scripts only run when the document and
 * the files share an origin. These helpers serve that document from /embed, which
 * is the path the carousel uses to hide its own header.
 */
const ORIGIN = "https://top20.whiskyadvocate.com";
const PREFIX = "/api/wa/top20-proxy";
// Bump when the rewrite changes. The upstream files are cached by their deployment id, so a rewrite
// change has to alter the address or browsers keep the previous copy.
const REV = "2";
const FORWARDED = ["accept", "rsc", "next-router-state-tree", "next-url", "next-router-prefetch", "cookie", "range"];

function stamp(text: string) {
  return text.replace(/\?dpl=(dpl_[A-Za-z0-9]+)/g, `?dpl=$1&rev=${REV}`);
}

function rewriteDocument(text: string) {
  return stamp(
    text
      .replace(/(?<=^|["'(=,\s])\/(?:_next\/|api\/whiskies|favicon)/g, (match) => PREFIX + match)
      .replaceAll('src="/images/', `src="${PREFIX}/images/`)
      .replaceAll('href="/images/', `href="${PREFIX}/images/`),
  );
}

function rewriteRuntime(text: string) {
  return stamp(
    text
      .replaceAll('let t="/_next/"', `let t="${PREFIX}/_next/"`)
      .replaceAll('path:"/_next/image"', `path:"${PREFIX}/_next/image"`)
      .replace(/\/images\//g, (match, offset, whole) => {
        const before = whole.slice(Math.max(0, offset - 24), offset);
        if (before.endsWith('src:"') && whole.startsWith("/images/logos/", offset)) return match;
        if (before.endsWith("top20-proxy")) return match;
        return PREFIX + match;
      }),
  );
}

export async function proxyTop20(request: Request, path: string[]) {
  if (path.some((part) => part === ".." || part.includes("\\") || part === "")) {
    return new NextResponse("Bad path", { status: 400 });
  }
  const incoming = new URL(request.url);
  const target = new URL(`${ORIGIN}/${path.map(encodeURIComponent).join("/")}`);
  incoming.searchParams.forEach((value, key) => target.searchParams.set(key, value));

  const headers = new Headers();
  for (const name of FORWARDED) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }
  headers.set("user-agent", request.headers.get("user-agent") || "whiskyadvocate-embed");

  const upstream = await fetch(target, { headers, redirect: "follow" });
  const type = upstream.headers.get("content-type") || "application/octet-stream";
  const textual = /text\/html|text\/x-component|text\/css|javascript/.test(type);
  let body: BodyInit = await upstream.arrayBuffer();
  if (textual) {
    const text = new TextDecoder().decode(body);
    body = /javascript/.test(type) ? rewriteRuntime(text) : rewriteDocument(text);
  }
  const cache = /\/_next\/static\//.test(target.pathname)
    ? "public, max-age=86400, s-maxage=86400"
    : "public, s-maxage=300, stale-while-revalidate=3600";
  return new NextResponse(body, {
    status: upstream.status,
    headers: { "content-type": type, "cache-control": cache },
  });
}
