import { regId, validUtr } from "@/lib/pay";
import { isAdmin, issueTicket, ticketReady } from "@/lib/ticket";
import { randomBytes } from "node:crypto";

/** Staff only: after checking the payment (UPI, Cash, or verified without UTR), issue the athlete's ticket.
 *  payMode = "upi"  → uses 12-digit UTR if provided, or auto-generates an 8-prefixed verified ref if blank
 *  payMode = "cash" → generates a unique 9-prefixed 12-digit reference (spot / on-venue cash payment)
 */
export async function POST(req: Request) {
  if (!ticketReady()) return Response.json({ error: "Ticket system not set up yet: ADMIN_KEY in Vercel is missing or shorter than 12 characters." }, { status: 503 });
  const b = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  if (!isAdmin(b.key)) return Response.json({ error: "Wrong staff password." }, { status: 401 });

  const s = (k: string, max = 120) => String(b[k] ?? "").trim().slice(0, max);
  const mode = s("payMode");
  const isCash = mode === "cash";
  const isBdfi = mode === "bdfi";
  const isStar = mode === "star" || (!isBdfi && Number(b.amount) === 0);
  const force = Boolean(b.force);
  const amount = isStar ? 0 : Number(b.amount);
  const rawUtr = s("utr");

  // Auto-generate a 12-digit reference for BDFI (6), free Star category (7), verified without UTR (8), or cash (9)
  const autoRef = (prefix: string) =>
    prefix + Date.now().toString().slice(-9) + randomBytes(1).readUInt8().toString().padStart(2, "0").slice(-2);

  const utr = isBdfi
    ? (rawUtr || autoRef("6"))
    : isStar
      ? autoRef("7")
      : isCash
        ? autoRef("9")
        : rawUtr
          ? rawUtr
          : autoRef("8");

  if (!isCash && !isStar && !isBdfi && rawUtr && !validUtr(utr)) return Response.json({ error: "UTR must be 12 digits (or leave it blank if no UTR)." }, { status: 400 });
  if (s("name").length < 2) return Response.json({ error: "Enter the athlete's name." }, { status: 400 });
  if (!s("category")) return Response.json({ error: "Choose the category." }, { status: 400 });
  if (!Number.isFinite(amount) || amount < 0 || amount > 1_00_000) return Response.json({ error: "Check the amount." }, { status: 400 });

  const assignedRegId = s("regId", 20).toUpperCase() || regId();
  const email = s("email", 120).toLowerCase();

  const r = await issueTicket({
    name: s("name", 80),
    phone: s("phone", 10),
    email: email || undefined,
    category: s("category"),
    when: s("when"),
    amount,
    utr,
    regId: assignedRegId,
    paymentMode: isBdfi ? "BDFI (Pay Anytime)" : isStar ? "Free (Star Category)" : isCash ? "Cash (Spot Registration)" : rawUtr ? "UPI" : "Verified (No UTR)",
    force,
    forceNotifications: Boolean(email),
  }, req.url);
  if (!force && "duplicate" in r) return Response.json({ error: `This reference already has a ticket (${r.duplicate}). Do not issue another.` }, { status: 409 });
  return Response.json(r);
}
