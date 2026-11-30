import { listScans } from "@/lib/pipeline";

export async function GET() {
  return Response.json({ scans: await listScans() });
}
