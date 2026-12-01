import { listScans } from "@/lib/store";

export async function GET() {
  return Response.json({ scans: await listScans() });
}
