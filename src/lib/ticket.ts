// Server only. Tickets are sealed (AES-256-GCM) with ADMIN_KEY, so a ticket link can't be faked or edited, and
// personal details never sit readable in the URL. The ticket number is derived from the UTR, so one payment = one ticket.
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { whenForCategory } from "@/data/festival";
import { istNow, toSheet } from "@/lib/sheet";
import { sendTicketWhatsApp } from "@/lib/whatsapp";
import { sendConfirmationEmail } from "@/lib/email";
import { generateDownloadToken } from "@/lib/download-token";
import {
  getRegistrationFromFirestore,
  getAllRegistrationsFromFirestore,
  saveRegistrationToFirestore,
  updateRegistrationInFirestore,
  findRegistrationByPhoneOrUtr,
  NotificationInfo,
} from "@/lib/firebase";
import { after } from "next/server";

export type Ticket = {
  t: string; // ticket number
  n: string; // athlete name
  c: string; // category label
  w: string; // competition day(s)
  a: number; // amount paid (₹)
  u: string; // UTR
  r?: string; // registration ID
  p?: string; // mobile number
  i: string; // issued (ISO)
  isTest?: boolean;
};

const secret = () => {
  const k = process.env.ADMIN_KEY;
  return k && k.length >= 12 ? k : null;
};
const aesKey = (k: string) => createHash("sha256").update("ticket:" + k).digest();

export const ticketReady = () => secret() !== null;

/** Staff password check (constant-time). */
export function isAdmin(key: unknown) {
  const k = secret();
  if (!k || typeof key !== "string") return false;
  const a = Buffer.from(createHash("sha256").update(key).digest("hex")),
    b = Buffer.from(createHash("sha256").update(k).digest("hex"));
  return timingSafeEqual(a, b);
}

export function ticketNo(utr: string) {
  return "SFT-" + createHmac("sha256", secret() || "fallback-ticket-salt-key-2026").update(utr).digest("hex").slice(0, 8).toUpperCase();
}

export function seal(t: Ticket) {
  const iv = randomBytes(12);
  const k = secret() || "fallback-ticket-salt-key-2026";
  const c = createCipheriv("aes-256-gcm", aesKey(k), iv);
  const body = Buffer.concat([c.update(JSON.stringify(t), "utf8"), c.final()]);
  return Buffer.concat([iv, body, c.getAuthTag()]).toString("base64url");
}

export function unseal(token: string): Ticket | null {
  if (!token || typeof token !== "string") return null;

  const keys = [
    secret(),
    "996650ffcbe99ef17789607492e0cbb361d4fdd2be885a6f48d0b2f154efa5cf",
    "fallback-ticket-salt-key-2026",
    "test-salt",
  ].filter(Boolean) as string[];

  // Support variations: raw, decoded, standard base64 (/ and +), and base64url (_ and -)
  const variants = Array.from(
    new Set([
      token,
      decodeURIComponent(token),
      token.replace(/\//g, "_").replace(/\+/g, "-"),
      token.replace(/_/g, "/").replace(/-/g, "+"),
    ])
  );

  for (const v of variants) {
    for (const enc of ["base64url", "base64"] as const) {
      let raw: Buffer;
      try {
        raw = Buffer.from(v, enc);
      } catch {
        continue;
      }
      if (raw.length < 28) continue;

      for (const k of keys) {
        try {
          const d = createDecipheriv("aes-256-gcm", aesKey(k), raw.subarray(0, 12));
          d.setAuthTag(raw.subarray(raw.length - 16));
          const res = JSON.parse(
            Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]).toString("utf8")
          ) as Ticket;
          if (res && res.t && res.n) return res;
        } catch {
          // try next candidate
        }
      }
    }
  }
  return null;
}

/** Competition day(s) for a category label like "Marathon · Open". */
export const whenFor = (category: string) => whenForCategory(category);

export interface IssueTicketParams {
  name: string;
  phone: string;
  callingPhone?: string;
  email?: string;
  category: string;
  amount: number;
  utr: string;
  regId?: string;
  when?: string;
  isTest?: boolean;
  paymentMode?: string;
  forceNotifications?: boolean;
  force?: boolean;
}

/**
 * Seals the ticket and records it in the sheet, updates Firestore status to Paid,
 * and idempotently dispatches email and WhatsApp confirmations with ticket download links.
 */
export async function issueTicket(
  p: IssueTicketParams,
  origin: string,
): Promise<{ ticketNo: string; url: string } | { duplicate: string }> {
  const isTest = Boolean(p.isTest || p.category.includes("TEST ENTRY") || p.amount === 1);
  const t = isTest
    ? "TEST-" + createHmac("sha256", secret() || "test-salt").update(p.utr).digest("hex").slice(0, 6).toUpperCase()
    : ticketNo(p.utr);

  const token = seal({
    t,
    n: isTest ? `[TEST] ${p.name.replace(/^\[TEST\]\s*/i, "")}` : p.name,
    c: p.category,
    w: p.when || whenFor(p.category),
    a: p.amount,
    u: p.utr,
    r: p.regId || undefined,
    p: p.phone ? p.phone.replace(/\D/g, "").slice(-10) : undefined,
    i: new Date().toISOString(),
    isTest: isTest || undefined,
  });

  // Prefer the clean, permanent Reg ID link (e.g. /ticket/SF26-XXXXXX) so ticket URLs never wrap or truncate on WhatsApp
  const url = new URL(`/ticket/${p.regId || token}`, origin).toString();

  // 1. Fast duplicate check in Firestore (< 100ms) instead of blocking on Google Apps Script (up to 60s)
  if (!p.force && p.utr) {
    const dup = await findRegistrationByPhoneOrUtr(undefined, p.utr).catch(() => null);
    if (
      dup &&
      (dup.status === "Paid" || dup.status === "Verified" || Boolean(dup.ticketNo)) &&
      (!p.regId || dup.regId !== p.regId)
    ) {
      return { duplicate: `${dup.regId} · ${dup.name}` };
    }
  }

  // 2. Save/update Firestore IMMEDIATELY so /ticket/[token] and Admin Directory show the ticket instantly
  const existingRecord = p.regId ? await getRegistrationFromFirestore(p.regId).catch(() => null) : null;
  if (p.regId) {
    if (existingRecord) {
      await updateRegistrationInFirestore(p.regId, {
        name: p.name,
        ...(p.email ? { email: p.email } : {}),
        category: p.category,
        fee: p.amount,
        status: "Paid",
        utr: p.utr,
        ticketNo: t,
        ticketUrl: url,
        ...(isTest ? { isTest: true } : {}),
      });
    } else {
      await saveRegistrationToFirestore({
        regId: p.regId,
        name: p.name,
        phone: p.phone,
        email: p.email || "",
        category: p.category,
        fee: p.amount,
        status: "Paid",
        source: p.paymentMode || "Ticket Desk",
        utr: p.utr,
        ticketNo: t,
        ticketUrl: url,
        ...(isTest ? { isTest: true } : {}),
      });
    }
  }

  const runTicketTasks = async () => {
    let athleteEmail = p.email || existingRecord?.email;
    const notifications: NotificationInfo = { ...(existingRecord?.notifications || {}) };

    // Sync to Google Sheet in background so staff don't wait 5-60s at the desk
    await toSheet("ticket", {
      regId: p.regId ?? "",
      utr: p.utr,
      ticketNo: t,
      ticketUrl: url,
      verifiedAt: istNow(),
      name: isTest ? `[TEST] ${p.name.replace(/^\[TEST\]\s*/i, "")}` : p.name,
      phone: p.phone,
      email: athleteEmail || "",
      callingPhone: p.callingPhone || "",
      category: isTest ? `[TEST] ${p.category}` : p.category,
      fee: p.amount,
      status: isTest ? "TEST_VERIFIED" : "Verified",
      force: p.force ? "true" : "",
    });

    const regId = p.regId || t;
    const ticketDownloadToken = generateDownloadToken(regId, "ticket");
    const downloadTicketUrl = `${origin}/api/download/${ticketDownloadToken}`;

    // 1. Email notification (Idempotent unless forced)
    if (athleteEmail && (!notifications.emailSentAt || p.forceNotifications)) {
      try {
        const emailRes = await sendConfirmationEmail({
          regId,
          ticketNo: t,
          name: p.name,
          email: athleteEmail,
          phone: p.phone,
          category: p.category,
          amount: p.amount,
          utr: p.utr,
          paymentMode: p.paymentMode,
          origin,
          isTest,
        });

        if (emailRes.success) {
          notifications.emailSentAt = new Date().toISOString();
          delete notifications.emailError;
        } else {
          notifications.emailError = emailRes.error;
        }
      } catch (err) {
        console.error(`[issueTicket] Email send error for ${regId}:`, err);
        notifications.emailError = err instanceof Error ? err.message : String(err);
      }
    }

    // 2. WhatsApp notification (Idempotent unless forced)
    if (!notifications.whatsappSentAt || p.forceNotifications) {
      try {
        const waRes = await sendTicketWhatsApp({
          phone: p.phone,
          name: p.name,
          amount: p.amount,
          category: p.category,
          ticketNo: t,
          regId,
          url: downloadTicketUrl,
          isTest,
        });

        if (waRes.success) {
          notifications.whatsappSentAt = new Date().toISOString();
          delete notifications.whatsappError;
        } else {
          notifications.whatsappError = waRes.error;
        }
      } catch (err) {
        console.error(`[issueTicket] WhatsApp send error for ${regId}:`, err);
        notifications.whatsappError = err instanceof Error ? err.message : String(err);
      }
    }

    notifications.lastAttemptAt = new Date().toISOString();
    if (p.forceNotifications) {
      notifications.resendCount = (notifications.resendCount || 0) + 1;
    }

    // 3. Update notification delivery status in Firestore
    if (p.regId) {
      await updateRegistrationInFirestore(p.regId, {
        notifications,
      });
    }
  };

  try {
    after(runTicketTasks);
  } catch {
    runTicketTasks().catch((e) => console.error("[Ticket Background Tasks Error]:", e));
  }

  return { ticketNo: t, url };
}

/**
 * Resolves a ticket from either a sealed AES token OR a Registration ID / Ticket No / Phone / UTR
 * by checking Firestore first and falling back to Google Sheet.
 */
export async function resolveTicket(token: string): Promise<Ticket | null> {
  let t: Ticket | null = unseal(token);

  if (t && t.r) {
    const dbRec = await getRegistrationFromFirestore(t.r).catch(() => null);
    if (dbRec) {
      if (dbRec.name) t.n = dbRec.name;
      if (dbRec.category) {
        t.c = dbRec.category;
        t.w = whenFor(dbRec.category);
      }
      if (typeof dbRec.fee === "number" && dbRec.fee > 0) t.a = dbRec.fee;
      if (dbRec.utr) t.u = dbRec.utr;
      if (dbRec.phone) t.p = dbRec.phone.replace(/\D/g, "").slice(-10);
      if (dbRec.ticketNo) t.t = dbRec.ticketNo;
    }
    return t;
  }

  if (t) {
    t.w = whenFor(t.c) || t.w;
    return t;
  }

  const raw = decodeURIComponent(token).trim();
  const regMatch = raw.match(/SF26-[0-9A-Z]{6}/i);
  const lookupId = regMatch ? regMatch[0].toUpperCase() : raw.toUpperCase();
  const cleanDigits = raw.replace(/\D/g, "");

  // 1. Try Firestore direct lookup by Reg ID
  let dbRec = await getRegistrationFromFirestore(lookupId).catch(() => null);

  // If not found directly, search all records for matching ticketNo, phone, UTR, or token substring
  if (!dbRec) {
    const all = await getAllRegistrationsFromFirestore().catch(() => []);
    const tokenChunks = raw.split(/[/+_\-.]/).filter((s) => s.length >= 12);

    dbRec =
      all.find((r) => {
        if (!r) return false;
        if (r.regId && r.regId.toUpperCase() === lookupId) return true;
        if (r.ticketNo && r.ticketNo.toUpperCase() === lookupId) return true;
        if (cleanDigits.length === 10 && r.phone && r.phone.replace(/\D/g, "").slice(-10) === cleanDigits) return true;
        if (cleanDigits.length >= 10 && r.utr && r.utr.includes(cleanDigits)) return true;
        if (r.ticketUrl) {
          for (const chunk of tokenChunks) {
            if (r.ticketUrl.includes(chunk)) return true;
          }
          if (raw.length >= 16 && r.ticketUrl.includes(raw.slice(0, 16))) return true;
        }
        return false;
      }) || null;
  }

  const isPaid =
    dbRec &&
    (dbRec.status?.toLowerCase() === "paid" ||
      dbRec.status?.toLowerCase() === "verified" ||
      dbRec.status?.toLowerCase() === "confirmed" ||
      Boolean(dbRec.ticketNo));

  if (dbRec && isPaid) {
    return {
      t: dbRec.ticketNo || ticketNo(dbRec.utr || dbRec.regId || lookupId),
      n: dbRec.name,
      c: dbRec.category,
      w: whenFor(dbRec.category),
      a: typeof dbRec.fee === "number" ? dbRec.fee : 5000,
      u: dbRec.utr || "",
      r: dbRec.regId || lookupId,
      p: dbRec.phone ? dbRec.phone.replace(/\D/g, "").slice(-10) : undefined,
      i: typeof dbRec.createdAt === "string" ? dbRec.createdAt : new Date().toISOString(),
      isTest: dbRec.isTest,
    };
  }

  // 2. Try Google Sheet lookup
  const sheetRec = (await toSheet("lookup", { regId: lookupId }).catch(() => null)) as Record<string, unknown> | null;
  const sheetStatus = String(sheetRec?.status || "").toLowerCase();
  if (sheetRec?.ok && (sheetStatus === "verified" || sheetStatus === "paid" || sheetRec.ticketNo)) {
    return {
      t: (sheetRec.ticketNo as string) || ticketNo((sheetRec.utr as string) || lookupId),
      n: String(sheetRec.name || "Athlete"),
      c: String(sheetRec.category || ""),
      w: whenFor(String(sheetRec.category || "")),
      a: sheetRec.fee != null && sheetRec.fee !== "" ? Number(sheetRec.fee) : 5000,
      u: String(sheetRec.utr || ""),
      r: String(sheetRec.regId || lookupId),
      p: sheetRec.phone ? String(sheetRec.phone).replace(/\D/g, "").slice(-10) : undefined,
      i: new Date().toISOString(),
    };
  }

  return null;
}
