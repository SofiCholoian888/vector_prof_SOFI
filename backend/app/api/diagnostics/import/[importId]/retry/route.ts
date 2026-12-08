import type { NextRequest } from "next/server";
import { POST as retryExtraction } from "../retry-extraction/route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function POST(request: NextRequest, context: Parameters<typeof retryExtraction>[1]) {
  return retryExtraction(request, context);
}
