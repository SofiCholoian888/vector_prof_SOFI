import { NextRequest, NextResponse } from "next/server";

import { listSelfGuidedSteps } from "@/lib/self-guided-steps";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function queryValue(request: NextRequest, name: string): string | null {
  const withUrl = request as NextRequest & { nextUrl?: { searchParams: URLSearchParams }; url?: string };
  const params = withUrl.nextUrl?.searchParams ?? (withUrl.url ? new URL(withUrl.url).searchParams : new URLSearchParams());
  return params.get(name);
}

export async function GET(request: NextRequest) {
  const result = listSelfGuidedSteps({
    professionId: queryValue(request, "professionId"),
    grade: queryValue(request, "grade"),
  });
  return NextResponse.json(result.body, { status: result.status });
}
