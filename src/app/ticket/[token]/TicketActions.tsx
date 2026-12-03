"use client";

export function TicketActions({ token, regId }: { token: string; regId?: string }) {
  const safeId = (regId || token).replace(/[^a-zA-Z0-9_-]/g, "");

  return (
    <div className="mt-6 space-y-3 print:hidden">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <a
          href={`/ticket/${token}/image`}
          download={`Ticket-${safeId}.png`}
          className="btn btn-gold w-full text-center"
        >
          🖼️ Download Image (PNG)
        </a>
        <a
          href={`/ticket/${token}/pdf`}
          download={`Ticket-${safeId}.pdf`}
          className="btn bg-white text-black font-bold hover:bg-white/90 w-full text-center"
        >
          📄 Download PDF
        </a>
      </div>
      <button
        type="button"
        onClick={() => window.print()}
        className="btn btn-line w-full cursor-pointer"
      >
        🖨️ Print Ticket
      </button>
    </div>
  );
}
