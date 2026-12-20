import { NextRequest, NextResponse } from "next/server";

export function middleware(request: NextRequest) {
  const username = process.env.DASHBOARD_USERNAME || "";
  const password = process.env.DASHBOARD_PASSWORD || "";
  if (!username || !password) return new NextResponse("Dashboard credentials are not configured.", { status: 503 });
  const auth = request.headers.get("authorization") || "";
  const expected = "Basic " + Buffer.from(username + ":" + password).toString("base64");
  if (auth !== expected) {
    return new NextResponse("Authentication required.", {
      status: 401,
      headers: { "WWW-Authenticate": 'Basic realm="Mills Control Plane", charset="UTF-8"', "Cache-Control": "no-store" }
    });
  }
  return NextResponse.next();
}
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
