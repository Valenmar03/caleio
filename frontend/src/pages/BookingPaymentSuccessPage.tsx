import { useEffect, useState } from "react";
import { useParams, useSearchParams, Link } from "react-router-dom";
import { CheckCircle, XCircle, Loader2, Clock } from "lucide-react";

type Status = "loading" | "confirmed" | "processing" | "review" | "manual" | "unconfirmed" | "error";

// Estados en los que la seña está en camino: no es un error y no hay que pagar de nuevo.
const WAITING: Partial<Record<Status, { title: string; text: string }>> = {
  processing: {
    title: "Pago en proceso",
    text: "MercadoPago está revisando tu pago. Cuando se apruebe, tu turno queda confirmado.",
  },
  review: {
    title: "Recibimos tu seña",
    text: "El horario que elegiste ya no está disponible. El negocio te va a contactar para coordinar otro o devolverte la seña.",
  },
  manual: {
    title: "Recibimos tu seña",
    text: "No pudimos confirmar tu turno automáticamente. El negocio va a revisar tu reserva y te va a contactar si hace falta.",
  },
  unconfirmed: {
    title: "Estamos confirmando tu turno",
    text: "Si tu pago fue aprobado, el turno se confirma solo en unos minutos. No hace falta que pagues de nuevo.",
  },
};

export default function BookingPaymentSuccessPage() {
  const { slug } = useParams<{ slug: string }>();
  const [searchParams] = useSearchParams();
  const paymentId = searchParams.get("payment_id");
  const pendingId = searchParams.get("external_reference");
  const hasPayment = !!paymentId && !!pendingId && searchParams.get("status") === "approved";

  const [status, setStatus] = useState<Status>(hasPayment ? "loading" : "error");
  const [errorMsg, setErrorMsg] = useState(hasPayment ? "" : "El pago no fue aprobado o faltan datos.");

  useEffect(() => {
    if (!hasPayment) return;

    const confirm = async () => {
      const res = await fetch(`/booking/${slug}/appointments/${pendingId}/confirm-payment`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paymentId }),
      });
      // Una falla del servidor o el límite de pedidos no dicen nada del pago:
      // el aviso de MercadoPago confirma el turno igual.
      if (res.status >= 500 || res.status === 429) return setStatus("unconfirmed");

      const data = await res.json();
      if (data.outcome === "PROCESSING") return setStatus("processing");
      if (data.outcome === "NEEDS_REVIEW") return setStatus(data.slotTaken ? "review" : "manual");
      // Un backend anterior responde solo { ok: true }.
      if (data.ok) return setStatus("confirmed");
      setStatus("error");
      setErrorMsg(data.error ?? "El pago no fue aprobado.");
    };

    confirm().catch(() => setStatus("unconfirmed"));
  }, [hasPayment, slug, pendingId, paymentId]);

  const waiting = WAITING[status];

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center px-4">
      <div className="w-full max-w-sm bg-white rounded-xl border border-slate-200 shadow-sm p-8 text-center">
        <div className="flex items-center justify-center gap-2 mb-6">
          <img src="/logo.png" alt="Caleio" className="w-7 h-7 object-contain" />
          <span className="text-lg font-semibold text-slate-800">Caleio</span>
        </div>

        {status === "loading" && (
          <>
            <Loader2 className="w-10 h-10 text-teal-500 animate-spin mx-auto mb-4" />
            <p className="text-slate-600 text-sm">Confirmando tu pago...</p>
          </>
        )}
        {status === "confirmed" && (
          <>
            <CheckCircle className="w-12 h-12 text-teal-500 mx-auto mb-4" />
            <h2 className="text-lg font-semibold text-slate-800 mb-2">¡Turno confirmado!</h2>
            <p className="text-sm text-slate-500 mb-6">Tu seña fue procesada correctamente. Tu turno está reservado.</p>
            <Link to={`/reservar/${slug}`} className="text-sm text-teal-600 hover:underline">Volver al inicio</Link>
          </>
        )}
        {waiting && (
          <>
            <Clock className="w-12 h-12 text-amber-400 mx-auto mb-4" />
            <h2 className="text-lg font-semibold text-slate-800 mb-2">{waiting.title}</h2>
            <p className="text-sm text-slate-500 mb-6">{waiting.text}</p>
            <Link to={`/reservar/${slug}`} className="text-sm text-teal-600 hover:underline">Volver al inicio</Link>
          </>
        )}
        {status === "error" && (
          <>
            <XCircle className="w-12 h-12 text-red-400 mx-auto mb-4" />
            <h2 className="text-lg font-semibold text-slate-800 mb-2">Algo salió mal</h2>
            <p className="text-sm text-slate-500 mb-6">{errorMsg}</p>
            <Link to={`/reservar/${slug}`} className="text-sm text-teal-600 hover:underline">Volver al inicio</Link>
          </>
        )}
      </div>
    </div>
  );
}
