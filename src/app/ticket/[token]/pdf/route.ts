import { generateTicketPdf } from "@/lib/pdf";
import { resolveTicket } from "@/lib/ticket";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const t = await resolveTicket(token);
  if (!t) return new Response("Ticket not valid", { status: 404 });

  const issued = new Date(t.i).toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  });

  const regId = t.r || t.t;
  const pdfBytes = await generateTicketPdf({
    regId,
    ticketNo: t.t,
    name: t.n,
    phone: t.p || "",
    email: "",
    category: t.c,
    amount: t.a,
    utr: t.u,
    dateStr: issued,
    verifyUrl: `https://sportsfestivalindia.com/ticket/${regId}`,
    isTest: Boolean(t.isTest || t.c.includes("TEST")),
  });

  const url = new URL(req.url);
  const inline = url.searchParams.get("inline") === "1";
  const safeId = regId.replace(/[^a-zA-Z0-9_-]/g, "");

  return new Response(Buffer.from(pdfBytes), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="Ticket-${safeId}.pdf"`,
      "Cache-Control": "no-store",
    },
  });
}
