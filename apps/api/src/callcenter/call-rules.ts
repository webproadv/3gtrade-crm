import { Tx } from '../db/database.service';
import { FieldValidationError } from '../metadata/field-types';

/**
 * Regole del call center (come TNC), verificate alla creazione di una chiamata:
 * - il contatto (o il lead) non deve essere in blacklist / "Non chiamare";
 * - Appuntamento: servono agente e data dell'appuntamento;
 * - "Ha risposto, da richiamare": serve la data del richiamo;
 * - "Non idoneo": serve la motivazione.
 */
export async function checkCall(tx: Tx, data: Record<string, unknown>, canForce = false) {
  const errors: Record<string, string> = {};
  if (!data.contact_id && !data.lead_id) errors.contact_id = 'indica il contatto o il lead chiamato';
  if (data.contact_id) {
    const contact = (
      await tx.query(`SELECT data FROM records WHERE id = $1 AND module = 'Contacts' AND deleted_at IS NULL`, [data.contact_id])
    ).rows[0];
    if (contact?.data?.do_not_call === true) errors.contact_id = 'contatto in blacklist o “Non chiamare”: chiamata non consentita';
  }
  if (data.lead_id) {
    const lead = (
      await tx.query(`SELECT data FROM records WHERE id = $1 AND module = 'Leads' AND deleted_at IS NULL`, [data.lead_id])
    ).rows[0];
    if (lead?.data?.do_not_call === true) errors.lead_id = 'lead in blacklist o “Non chiamare”: chiamata non consentita';
  }
  const outcome = (
    await tx.query(`SELECT label, data FROM records WHERE id = $1 AND module = 'CallOutcomes' AND deleted_at IS NULL`, [data.outcome_id])
  ).rows[0];
  const effect = outcome?.data?.effect;
  if (effect === 'Appuntamento') {
    if (!data.agent_id) errors.agent_id = 'seleziona l’agente';
    if (!data.appointment_at) errors.appointment_at = 'indica data e ora dell’appuntamento';
    if (data.agent_id && data.appointment_at) {
      // se il consulente ha un'agenda, vale la stessa disponibilità della lavagna
      const ag = (
        await tx.query(`SELECT id FROM records WHERE module = 'Agents' AND deleted_at IS NULL AND data->>'user_id' = $1 LIMIT 1`, [data.agent_id])
      ).rows[0];
      if (ag) {
        await lockAgent(tx, ag.id);
        const start = new Date(String(data.appointment_at));
        const e = await bookingErrors(tx, { agentId: ag.id, start: start.toISOString(), end: new Date(start.getTime() + 3600000).toISOString(), leadId: data.lead_id }, { canForce, reason: data.exception_reason });
        const msg = e.start ?? e.end ?? e.agent_id;
        if (msg) errors.appointment_at = msg;
        if (e.exception_reason) errors.exception_reason = e.exception_reason;
      }
    }
  }
  if (effect === 'Richiamare' && !data.callback_at) errors.callback_at = 'indica quando richiamare';
  if (outcome?.label === 'Non idoneo' && !data.reason) errors.reason = 'seleziona la motivazione';
  if (Object.keys(errors).length) throw new FieldValidationError(errors);
}

/** Serializza le prenotazioni dello stesso agente: due richieste contemporanee non possono occupare la stessa fascia. */
export async function lockAgent(tx: Tx, agentRecordId: string) {
  await tx.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`agent-slot:${agentRecordId}`]);
}

const TZ = 'Europe/Rome';
const WEEKDAYS = ['dom', 'lun', 'mar', 'mer', 'gio', 'ven', 'sab'];

/** Giorno della settimana, data e ora (locali, fuso italiano) di un istante. */
function localParts(d: Date) {
  const f = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short' });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday);
  return { day: `${p.year}-${p.month}-${p.day}`, minutes: (Number(p.hour) % 24) * 60 + Number(p.minute), weekday: WEEKDAYS[dow] };
}
const toMinutes = (hhmm: unknown, fallback: number) => {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm ?? ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : fallback;
};

/**
 * Può il centralino prendere un appuntamento in questa fascia dell'agente? Le specifiche dell'agente (lavagna)
 * delimitano la presa appuntamento: agenda non in sola lettura, giorni nascosti, orario di lavoro, durata minima,
 * prenotabile da N giorni, limite giornaliero, regioni operative, e nessuna sovrapposizione con slot personali
 * del consulente o altri impegni. Restituisce i messaggi di errore per campo (vuoto = libero).
 */
export async function bookingErrors(
  tx: Tx,
  q: { agentId: string; start: string; end: string; leadId?: unknown; ignoreSlotId?: string },
  opts: { canForce?: boolean; reason?: unknown } = {},
): Promise<Record<string, string>> {
  // blocchi "duri" (sovrapposizioni, data nel passato) e "superabili" (orari, limiti, zona...): questi ultimi
  // il centralino può forzarli indicando una motivazione ("gestisci eccezioni")
  const hard: Record<string, string> = {};
  const soft: Record<string, string> = {};
  const errors = soft;
  const agent = (
    await tx.query(`SELECT label, data FROM records WHERE id = $1 AND module = 'Agents' AND deleted_at IS NULL`, [q.agentId])
  ).rows[0];
  if (!agent) return {};
  const a = agent.data as Record<string, any>;
  const s = (await tx.query(`SELECT data FROM records WHERE module = 'CallSettings' AND deleted_at IS NULL LIMIT 1`)).rows[0]?.data ?? {};
  const start = new Date(q.start);
  const end = new Date(q.end);
  const st = localParts(start);
  const en = localParts(end);

  if (a.active === false) errors.agent_id = `${agent.label} non è attivo`;
  if (a.agenda_read_only === true) errors.agent_id = 'l’agenda di questo agente è in sola lettura';
  const hidden = String(s.agenda_hidden_days ?? 'Dom').split(',').map((x) => x.trim().toLowerCase().slice(0, 3)).filter(Boolean);
  if (hidden.includes(st.weekday)) errors.start = 'giorno non prenotabile (nascosto nel calendario agenti)';
  const ws = toMinutes(a.work_start, 9 * 60);
  const we = toMinutes(a.work_end, 18 * 60);
  if (st.minutes < ws || en.minutes > we || en.day !== st.day) errors.start = `fuori dall’orario di lavoro dell’agente (${a.work_start ?? '09:00'}-${a.work_end ?? '18:00'})`;
  const minMin = Number(s.agenda_min_slot_minutes) || 0;
  if ((end.getTime() - start.getTime()) / 60000 < minMin) errors.end = `durata minima ${minMin} minuti`;
  const fromDays = Number(s.agenda_book_from_days) || 0;
  if (start.getTime() < Date.now()) hard.start = 'data nel passato';
  else if (start.getTime() < Date.now() + fromDays * 86400000) errors.start = `prenotabile da ${fromDays} giorni da oggi`;

  const clash = (
    await tx.query(
      `SELECT data->>'slot_type' AS t, data->>'start' AS s, data->>'end' AS e FROM records
        WHERE module = 'AgentSlots' AND deleted_at IS NULL AND data->>'agent_id' = $1 AND id <> coalesce($4::uuid, '00000000-0000-0000-0000-000000000000')
          AND data->>'slot_type' IN ('Appuntamento', 'Trasferta', 'Personale')
          AND (data->>'start')::timestamptz < $3::timestamptz AND (data->>'end')::timestamptz > $2::timestamptz
        ORDER BY (data->>'slot_type' = 'Personale') DESC LIMIT 1`,
      [q.agentId, start.toISOString(), end.toISOString(), q.ignoreSlotId ?? null],
    )
  ).rows[0];
  if (clash) {
    const hhmm = (iso: string) => {
      const m = localParts(new Date(iso)).minutes;
      return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    };
    const what = clash.t === 'Personale' ? 'un impegno personale' : clash.t === 'Trasferta' ? 'una trasferta' : 'un appuntamento';
    hard.start = `Slot occupato: ${agent.label} ha già ${what} dalle ${hhmm(clash.s)} alle ${hhmm(clash.e)}. Non è possibile inserire l’appuntamento in questa fascia.`;
  }

  // impegni inseriti dal CRM (attività «Appuntamento» del consulente): occupano la fascia come uno slot personale
  if (!clash && a.user_id) {
    const act = (
      await tx.query(
        `SELECT r.data->>'start' AS s, coalesce(nullif(r.data->>'end', ''), (((r.data->>'start')::timestamptz) + interval '30 minutes')::text) AS e, r.label
           FROM records r
          WHERE r.module = 'Activities' AND r.deleted_at IS NULL AND r.owner_id::text = $1
            AND r.data->>'activity_type' = 'Appuntamento' AND coalesce(r.data->>'status', 'Pianificata') = 'Pianificata'
            AND (r.data->>'start')::timestamptz < $3::timestamptz
            AND coalesce(nullif(r.data->>'end', '')::timestamptz, ((r.data->>'start')::timestamptz) + interval '30 minutes') > $2::timestamptz
            AND (r.data->>'start')::timestamptz > $2::timestamptz - interval '1 day'
            AND NOT EXISTS (SELECT 1 FROM records sl WHERE sl.module = 'AgentSlots' AND sl.deleted_at IS NULL AND sl.data->>'agent_id' = $4
                              AND sl.data->>'slot_type' = 'Appuntamento' AND (sl.data->>'start')::timestamptz = (r.data->>'start')::timestamptz)
          ORDER BY r.data->>'start' LIMIT 1`,
        [String(a.user_id), start.toISOString(), end.toISOString(), q.agentId],
      )
    ).rows[0];
    if (act) {
      const hhmm = (iso: string) => {
        const m = localParts(new Date(iso)).minutes;
        return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
      };
      hard.start = `Slot occupato: ${agent.label} ha già un impegno in agenda CRM dalle ${hhmm(act.s)} alle ${hhmm(act.e)}. Non è possibile inserire l’appuntamento in questa fascia.`;
    }
  }

  const max = Number(a.max_daily_appointments) || 0;
  if (max > 0) {
    const n = (
      await tx.query(
        `SELECT count(*)::int AS n FROM records
          WHERE module = 'AgentSlots' AND deleted_at IS NULL AND data->>'agent_id' = $1 AND data->>'slot_type' = 'Appuntamento'
            AND ((data->>'start')::timestamptz AT TIME ZONE '${TZ}')::date = $2::date AND id <> coalesce($3::uuid, '00000000-0000-0000-0000-000000000000')`,
        [q.agentId, st.day, q.ignoreSlotId ?? null],
      )
    ).rows[0].n;
    if (n >= max) errors.start = `limite di ${max} appuntamenti al giorno raggiunto per ${agent.label}`;
  }
  const regions: string[] = Array.isArray(a.regions) ? a.regions : [];
  if (regions.length && q.leadId) {
    const lead = (await tx.query(`SELECT data FROM records WHERE id = $1 AND module = 'Leads'`, [q.leadId])).rows[0];
    const region = lead?.data?.lead_region;
    if (region && !regions.includes(region)) errors.agent_id = `${agent.label} non opera in ${region} (regioni: ${regions.join(', ')})`;
  }
  const reason = String(opts.reason ?? '').trim();
  if (reason && !opts.canForce) return { ...soft, ...hard, exception_reason: 'solo il centralino può forzare i blocchi' };
  const remaining = reason.length >= 3 ? {} : soft;
  const out: Record<string, string> = { ...remaining, ...hard };
  if (Object.keys(out).length && !Object.keys(hard).length && opts.canForce) {
    out.exception_reason = 'Il sistema blocca questo appuntamento: puoi forzarlo con “Gestisci eccezioni” indicando una motivazione';
  }
  return out;
}

/**
 * Regole dell'agenda agenti: fine dopo l'inizio; i consulenti (senza accesso completo) inseriscono solo slot
 * "Personale" nella propria agenda; il centralino prenota appuntamenti nel rispetto di `bookingErrors`.
 */
export async function checkAgentSlot(
  tx: Tx,
  data: Record<string, unknown>,
  actor: { userId: string; privileged: boolean },
  ignoreSlotId?: string,
) {
  let errors: Record<string, string> = {};
  if (data.start && data.end && new Date(String(data.end)) <= new Date(String(data.start))) errors.end = 'la fine deve essere dopo l’inizio';
  const agent = (
    await tx.query(`SELECT label, data FROM records WHERE id = $1 AND module = 'Agents' AND deleted_at IS NULL`, [data.agent_id])
  ).rows[0];
  if (!actor.privileged) {
    if (data.slot_type !== 'Personale') errors.slot_type = 'puoi inserire solo slot personali';
    if (agent?.data?.user_id !== actor.userId) errors.agent_id = 'puoi inserire slot solo nella tua agenda';
  }
  if (!Object.keys(errors).length && data.slot_type === 'Appuntamento' && data.start && data.end) {
    await lockAgent(tx, String(data.agent_id));
    errors = await bookingErrors(tx, { agentId: String(data.agent_id), start: String(data.start), end: String(data.end), leadId: data.lead_id, ignoreSlotId }, { canForce: actor.privileged, reason: data.exception_reason });
  } else if (!Object.keys(errors).length && data.slot_type === 'Personale' && data.start && data.end) {
    // lo slot personale non può coprire un appuntamento già fissato dal centralino
    await lockAgent(tx, String(data.agent_id));
    const busy = (
      await tx.query(
        `SELECT 1 FROM records WHERE module = 'AgentSlots' AND deleted_at IS NULL AND data->>'agent_id' = $1
            AND data->>'slot_type' IN ('Appuntamento', 'Trasferta') AND id <> coalesce($4::uuid, '00000000-0000-0000-0000-000000000000')
            AND (data->>'start')::timestamptz < $3::timestamptz AND (data->>'end')::timestamptz > $2::timestamptz LIMIT 1`,
        [data.agent_id, new Date(String(data.start)).toISOString(), new Date(String(data.end)).toISOString(), ignoreSlotId ?? null],
      )
    ).rows[0];
    if (busy) errors.start = 'in questa fascia hai già un appuntamento fissato: non puoi renderla personale';
  } else if (agent?.data?.agenda_read_only === true && data.slot_type !== 'Personale') {
    errors.agent_id = 'l’agenda di questo agente è in sola lettura';
  }
  if (Object.keys(errors).length) throw new FieldValidationError(errors);
}
