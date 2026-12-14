import type { NextRequest } from "next/server";

import { exportRoutePdf, sendRoutePdf } from "@/lib/report-delivery";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export function GET(request: NextRequest) {
  return exportRoutePdf(request);
}

export function POST(request: NextRequest) {
  return sendRoutePdf(request);
}
