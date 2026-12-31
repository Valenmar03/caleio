import { format } from "date-fns";
import type { ConflictingAppointment } from "../../types/entities";

type Props = {
  title: string;
  conflicts: ConflictingAppointment[];
  pending: boolean;
  cancelLabel: string;
  keepLabel: string;
  onCancelAppointments: () => void;
  onKeepAppointments: () => void;
  onClose: () => void;
};

/** Qué hacer con los turnos que quedan adentro de un cierre o un bloqueo. */
export default function AppointmentConflictsDialog({
  title,
  conflicts,
  pending,
  cancelLabel,
  keepLabel,
  onCancelAppointments,
  onKeepAppointments,
  onClose,
}: Props) {
  const plural = conflicts.length > 1 ? "s" : "";
  const withoutEmail = conflicts.some((appt) => !appt.client.email);
  // Tiene email pero no le va a llegar: el negocio apagó las notificaciones.
  const notificationsOff = conflicts.some((appt) => appt.client.email && !appt.willNotify);
  const hasPaidDeposit = conflicts.some((appt) => appt.status === "DEPOSIT_PAID");

  return (
    <div className="fixed inset-0 z-300 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-slate-900/50" onClick={onClose} />
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="relative z-10 w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl"
      >
        <h3 className="text-base font-semibold text-slate-900 mb-1">{title}</h3>
        <p className="text-sm text-slate-500 mb-4">
          Hay {conflicts.length} turno{plural} activo{plural} en ese rango. ¿Qué querés hacer con ellos?
        </p>

        <div className="space-y-2 mb-5 max-h-48 overflow-y-auto">
          {conflicts.map((appt) => (
            <div key={appt.id} className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
              <div>
                <p className="text-sm font-medium text-slate-700">{appt.client.fullName}</p>
                <p className="text-xs text-slate-400">{appt.service.name} · {format(new Date(appt.startAt), "dd/MM HH:mm")} – {format(new Date(appt.endAt), "HH:mm")}</p>
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1">
                {appt.status === "DEPOSIT_PAID" && (
                  <span className="rounded-md border border-amber-200 bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700">
                    Seña paga
                  </span>
                )}
                {!appt.client.email && (
                  <span className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-xs font-medium text-slate-500">
                    Sin email
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>

        {(notificationsOff || withoutEmail) && (
          <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {notificationsOff
              ? "Las notificaciones por email están apagadas: si cancelás, avisales vos."
              : "A quienes no tienen email avisales vos."}
          </p>
        )}

        {hasPaidDeposit && (
          <p className="mb-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            Caleio no devuelve las señas: coordinalo con el cliente.
          </p>
        )}

        <div className="flex flex-col gap-2">
          <button
            type="button"
            disabled={pending}
            onClick={onCancelAppointments}
            className="w-full rounded-xl bg-red-50 px-4 py-2.5 text-sm font-medium text-red-700 hover:bg-red-100 disabled:opacity-50 transition-colors"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            disabled={pending}
            onClick={onKeepAppointments}
            className="w-full rounded-xl bg-slate-100 px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-200 disabled:opacity-50 transition-colors"
          >
            {keepLabel}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="w-full rounded-xl px-4 py-2 text-sm text-slate-400 hover:text-slate-600 transition-colors"
          >
            Cancelar
          </button>
        </div>
      </div>
    </div>
  );
}
