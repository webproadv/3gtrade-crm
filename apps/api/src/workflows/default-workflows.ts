import { WorkflowBody } from './workflow-config';

/**
 * Workflow di esempio creati con ogni azienda, presi dai processi più usati in vtenext.
 * Nessuno invia email: dal CRM partono solo i riepiloghi appuntamenti agli agenti.
 */
export const DEFAULT_WORKFLOWS: WorkflowBody[] = [
  {
    name: 'Welcome Letter alla firma della PDA',
    description:
      "Quando la PDA passa a Firmata crea una chiamata di benvenuto per l'assegnatario.",
    module: 'SalesOrders',
    active: true,
    trigger: { type: 'field_change', field: 'status' },
    conditions: [{ field: 'status', op: 'eq', value: 'Firmata' }],
    actions: [
      {
        type: 'create_activity',
        subject: 'Chiamata di benvenuto - $account_id$',
        activityType: 'Chiamata',
        dueDays: 2,
        assignTo: 'owner',
        description: 'PDA $order_number$ firmata: chiamare il cliente per il benvenuto e i prossimi passi.',
      },
    ],
  },
  {
    name: 'PDA in documentazione incompleta da 7 giorni',
    description: "Se la PDA resta in Documentazione incompleta per 7 giorni crea un promemoria per l'assegnatario.",
    module: 'SalesOrders',
    active: true,
    trigger: { type: 'scheduled', from: 'changed:status', days: 7 },
    conditions: [{ field: 'status', op: 'eq', value: 'Documentazione incompleta' }],
    actions: [
      {
        type: 'create_activity',
        subject: 'Sollecitare documenti mancanti - $order_number$',
        activityType: 'Compito',
        dueDays: 0,
        assignTo: 'owner',
        description: 'La PDA $order_number$ di $account_id$ è in documentazione incompleta da 7 giorni.',
      },
    ],
  },
  {
    name: 'Opportunità in chiusura tra 7 giorni',
    description: "Promemoria per l'assegnatario 7 giorni prima della data di chiusura prevista di un'opportunità aperta.",
    module: 'Opportunities',
    active: true,
    trigger: { type: 'scheduled', from: 'field:close_date', days: -7 },
    conditions: [
      { field: 'sales_stage', op: 'neq', value: 'Chiusa vinta' },
      { field: 'sales_stage', op: 'neq', value: 'Chiusa persa' },
    ],
    actions: [
      {
        type: 'create_activity',
        subject: 'Verificare la chiusura di $name$',
        activityType: 'Compito',
        dueDays: 0,
        assignTo: 'owner',
        description: 'Chiusura prevista il $close_date$ ($amount$).',
      },
    ],
  },
];
