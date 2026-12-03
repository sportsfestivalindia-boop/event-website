"use client";

import { useEffect, useMemo, useState } from "react";
import { CHAMPIONSHIPS, EVENT } from "@/data/festival";
import { inr } from "@/lib/format";
import { WhatsAppGlyph } from "@/components/icons";

// Every category label exactly as athletes see it at registration, with its fee and competition day.
const CATEGORIES = CHAMPIONSHIPS.flatMap((c) =>
  c.divisions.flatMap((d) =>
    d.classes.map((k) => ({ label: `${c.sport} · ${d.name}${d.classes.length > 1 ? ` · ${k}` : ""}`, fee: d.fee ?? EVENT.fee, when: c.when })),
  ),
);

const STAR_CATEGORY = CATEGORIES.find((c) => c.fee === 0);
const BDFI_CATEGORIES = CATEGORIES.filter((c) => c.label.includes("(BDFI)"));

const input = "h-12 w-full rounded-lg border border-line bg-raise px-4 text-base outline-none focus:border-gold";
const KEY = "sf26_staff_key";

export function TicketDesk() {
  const [key, setKey] = useState("");
  const [payMode, setPayMode] = useState<"upi" | "cash" | "star" | "bdfi">("upi");
  const [f, setF] = useState({ name: "", phone: "", email: "", regId: "", utr: "", category: CATEGORIES[0].label, amount: String(CATEGORIES[0].fee) });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [issued, setIssued] = useState<{ ticketNo: string; url: string; name: string; phone: string; email: string; category: string } | null>(null);

  useEffect(() => {
    try {
      const k = localStorage.getItem(KEY);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time restore of the remembered staff password
      if (k) setKey(k);
    } catch {}
  }, []);

  const activeCategories = payMode === "bdfi" && BDFI_CATEGORIES.length > 0 ? BDFI_CATEGORIES : CATEGORIES;
  const cat = useMemo(() => activeCategories.find((c) => c.label === f.category) || CATEGORIES.find((c) => c.label === f.category), [activeCategories, f.category]);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const utrOk = payMode === "cash" || payMode === "star" || payMode === "bdfi" || f.utr.length === 0 || /^\d{12}$/.test(f.utr);
  const ok = key.length >= 12 && f.name.trim().length > 1 && /^\d{10}$/.test(f.phone) && utrOk && !!cat;

  async function issue(force = false) {
    setError("");
    setBusy(true);
    try {
      const res = await fetch("/api/ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, payMode, force, name: f.name, phone: f.phone, email: f.email, regId: f.regId, utr: f.utr, category: f.category, when: cat?.when ?? "", amount: Number(f.amount) }),
      });
      const d = await res.json();
      if (!res.ok) throw new Error(d.error ?? "Could not issue the ticket.");
      try {
        localStorage.setItem(KEY, key);
      } catch {}
      setIssued({ ticketNo: d.ticketNo, url: d.url, name: f.name, phone: f.phone, email: f.email, category: f.category });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (issued) {
    const cleanPhone = (issued.phone || "").replace(/\D/g, "").slice(-10);
    const msg = `✅ Payment verified — ${EVENT.name} ${EVENT.year}\n\nHi ${issued.name}, your ticket is ready.\nTicket No: ${issued.ticketNo}\n${issued.category}\n\nOpen your ticket: ${issued.url}\n\nShow this ticket and your Government ID at check-in. ${EVENT.dateLabel} · ${EVENT.venue}, Bhubaneswar.\n— All Odisha Gym Association`;
    const waUrl = cleanPhone
      ? `https://api.whatsapp.com/send/?phone=91${cleanPhone}&text=${encodeURIComponent(msg)}`
      : `https://api.whatsapp.com/send/?text=${encodeURIComponent(msg)}`;
    return (
      <div className="card p-6">
        <p className="label text-gold">Ticket issued</p>
        <p className="display mt-2 text-5xl text-gold">{issued.ticketNo}</p>
        <p className="mt-2 font-semibold">{issued.name}</p>
        <p className="text-sm text-muted">{issued.category}</p>
        {issued.email && (
          <p className="mt-2 text-xs text-wa font-semibold">📧 Ticket PDF auto-sent to {issued.email}</p>
        )}
        <div className="mt-6 flex flex-col gap-3">
          <a
            href={waUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn w-full bg-wa text-white flex items-center justify-center gap-2"
          >
            <WhatsAppGlyph className="size-6" /> Send ticket on WhatsApp {cleanPhone ? `(+91 ${cleanPhone})` : ""}
          </a>
          <a href={issued.url} target="_blank" rel="noopener" className="btn btn-line w-full">
            Open & Print ticket
          </a>
          <div className="grid grid-cols-2 gap-2">
            <a href={`${issued.url}/image`} download={`Ticket-${issued.ticketNo}.png`} className="btn btn-line w-full text-sm">
              🖼️ Download PNG
            </a>
            <a href={`${issued.url}/pdf`} download={`Ticket-${issued.ticketNo}.pdf`} className="btn btn-line w-full text-sm">
              📄 Download PDF
            </a>
          </div>
          <button onClick={() => navigator.clipboard?.writeText(issued.url)} className="text-sm text-muted underline">
            Copy ticket link
          </button>
          <button
            onClick={() => {
              setIssued(null);
              setF({ ...f, name: "", phone: "", email: "", regId: "", utr: "" });
            }}
            className="btn btn-gold w-full"
          >
            Next ticket
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <label className="block">
        <span className="mb-2 block text-sm font-semibold">Staff password</span>
        <input className={input} type="password" value={key} onChange={(e) => setKey(e.target.value)} autoComplete="current-password" />
      </label>

      {/* Payment mode toggle */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 rounded-lg border border-line p-1">
        <button
          type="button"
          onClick={() => setPayMode("upi")}
          className={`rounded-md py-2 px-2 text-xs sm:text-sm font-semibold transition-colors ${payMode === "upi" ? "bg-gold text-black" : "text-muted hover:text-white"}`}
        >
          UPI / Bank
        </button>
        <button
          type="button"
          onClick={() => setPayMode("cash")}
          className={`rounded-md py-2 px-2 text-xs sm:text-sm font-semibold transition-colors ${payMode === "cash" ? "bg-gold text-black" : "text-muted hover:text-white"}`}
        >
          💵 Cash (Spot)
        </button>
        <button
          type="button"
          onClick={() => {
            setPayMode("star");
            setF((prev) => ({
              ...prev,
              category: STAR_CATEGORY ? STAR_CATEGORY.label : prev.category,
              amount: "0",
              utr: "",
            }));
          }}
          className={`rounded-md py-2 px-2 text-xs sm:text-sm font-semibold transition-colors ${payMode === "star" ? "bg-gold text-black" : "text-muted hover:text-white"}`}
        >
          ⭐ Star (Free)
        </button>
        <button
          type="button"
          onClick={() => {
            setPayMode("bdfi");
            const firstBdfi = BDFI_CATEGORIES[0];
            setF((prev) => ({
              ...prev,
              category: firstBdfi ? firstBdfi.label : prev.category,
              amount: firstBdfi ? String(firstBdfi.fee) : prev.amount,
              utr: "",
            }));
          }}
          className={`rounded-md py-2 px-2 text-xs sm:text-sm font-semibold transition-colors ${payMode === "bdfi" ? "bg-gold text-black" : "text-muted hover:text-white"}`}
        >
          🏛️ BDFI
        </button>
      </div>

      {payMode === "upi" ? (
        <>
          <div className="rounded-lg border border-amber-400/40 bg-amber-400/10 p-3 text-sm">
            Confirm payment was received. If you have the 12-digit UTR enter it below — or leave it blank if no UTR is available.
          </div>
          <label className="block">
            <span className="mb-2 block text-sm font-semibold">
              UTR / UPI reference <span className="font-normal text-muted">(Optional — leave blank if no UTR)</span>
            </span>
            <input className={`${input} tnum tracking-widest`} value={f.utr} onChange={(e) => setF({ ...f, utr: e.target.value.replace(/\D/g, "").slice(0, 12) })} inputMode="numeric" placeholder="12 digits (optional)" />
          </label>
        </>
      ) : payMode === "star" ? (
        <div className="rounded-lg border border-gold/40 bg-gold/10 p-3 text-sm">
          <b>⭐ Star Category (Free Entry)</b> — physically disabled / para athletes do not need to pay. No UTR or payment needed; ticket will be issued immediately.
        </div>
      ) : payMode === "bdfi" ? (
        <div className="rounded-lg border border-sky-400/40 bg-sky-400/10 p-3 text-sm">
          <b>🏛️ BDFI (Pay Anytime)</b> — issue the ticket right now without waiting for payment or UTR. The athlete can pay anytime later (online via their ticket/payment link or at the venue).
        </div>
      ) : (
        <div className="rounded-lg border border-green-400/40 bg-green-400/10 p-3 text-sm">
          <b>Spot / Cash registration</b> — collect the full cash amount first, then issue the ticket. A unique reference number will be generated automatically.
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-2 block text-sm font-semibold">Athlete name</span>
          <input className={input} value={f.name} onChange={set("name")} />
        </label>
        <label className="block">
          <span className="mb-2 block text-sm font-semibold">Athlete WhatsApp number</span>
          <input className={input} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value.replace(/\D/g, "").slice(-10) })} inputMode="numeric" placeholder="10 digits" />
        </label>
      </div>
      <label className="block">
        <span className="mb-2 block text-sm font-semibold">
          Athlete Gmail / Email <span className="font-normal text-muted">(Optional — auto-sends ticket PDF to Gmail)</span>
        </span>
        <input className={input} type="email" value={f.email} onChange={set("email")} placeholder="athlete@gmail.com" />
      </label>
      <label className="block">
        <span className="mb-2 block text-sm font-semibold">
          {payMode === "bdfi" ? "BDFI Boxing Weight Category (Boys & Girls)" : "Category"}
        </span>
        <select
          className={input}
          value={f.category}
          onChange={(e) => {
            const selected = activeCategories.find((c) => c.label === e.target.value);
            const fee = selected?.fee ?? "";
            if (selected?.fee === 0) setPayMode("star");
            setF({ ...f, category: e.target.value, amount: String(fee) });
          }}
        >
          {activeCategories.map((c) => (
            <option key={c.label} value={c.label}>
              {c.label} — {c.fee === 0 ? "FREE (Star Category)" : inr(c.fee)}
            </option>
          ))}
        </select>
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="mb-2 block text-sm font-semibold">Amount received (₹)</span>
          <input className={input} value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value.replace(/\D/g, "") })} inputMode="numeric" />
        </label>
        <label className="block">
          <span className="mb-2 block text-sm font-semibold">
            Registration ID <span className="font-normal text-muted">(from their message)</span>
          </span>
          <input className={`${input} uppercase`} value={f.regId} onChange={set("regId")} placeholder="SF26-XXXXXX" />
        </label>
      </div>
      {cat && Number(f.amount) !== cat.fee && <p className="text-sm text-red-300">Amount differs from the {inr(cat.fee)} fee — double-check before issuing.</p>}
      {error && (
        <div className="space-y-3 rounded-lg border border-red-500/50 bg-red-500/10 p-4 text-sm text-red-300">
          <p>{error}</p>
          {(error.includes("already has a ticket") || error.includes("duplicate")) && (
            <button
              type="button"
              onClick={() => issue(true)}
              disabled={busy}
              className="btn bg-gold text-black font-bold w-full py-2.5 text-sm hover:brightness-110 shadow-lg cursor-pointer"
            >
              {busy ? "Re-issuing…" : "🔄 Re-issue / Overwrite Ticket Anyway"}
            </button>
          )}
        </div>
      )}
      <button onClick={() => issue(false)} disabled={!ok || busy} className="btn btn-gold w-full disabled:opacity-40">
        {busy ? "Issuing…" : "Issue ticket"}
      </button>
    </div>
  );
}
