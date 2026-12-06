import { useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useSession } from '../session';

/** Moduli della zona call center: stanno nel loro gruppo, non nell'elenco generale. */
const CC_MODULES = ['Calls', 'Zones', 'CallOperators', 'Agents', 'AgentSlots', 'CallScripts', 'MessageTemplates', 'CallOutcomes', 'CallSettings'];
const CC_ARCHIVES = ['Zones', 'CallOperators', 'Agents', 'CallScripts', 'MessageTemplates', 'CallOutcomes', 'CallSettings'];

type Item = { to: string; label: string; end?: boolean };

export function Layout() {
  const { me, modules, logout } = useSession();
  const { pathname } = useLocation();
  const has = (n: string) => modules.some((m) => m.name === n);

  type Section = { id: string; label: string; items: Item[] };
  const groups: { id: string; label: string; items?: Item[]; sections?: Section[] }[] = [];
  const crm = modules.filter((m) => !CC_MODULES.includes(m.name));
  if (crm.length) groups.push({ id: 'crm', label: 'Vendite e anagrafiche', items: crm.map((m) => ({ to: `/m/${m.name}`, label: m.label })) });
  if (has('Calls')) {
    // un'unica voce TNC, visibile solo a centralino, manager e amministratori (chi ha il modulo Chiamate)
    const sections: Section[] = [
      {
        id: 'cc',
        label: 'Call center',
        items: [
          { to: '/callcenter', label: 'Dashboard operatore', end: true },
          { to: '/callcenter/nuovo-lead', label: 'Inserimento lead' },
          { to: '/callcenter/riepilogo', label: 'Riepilogo chiamate' },
          { to: '/callcenter/zone', label: 'Ricerca per zona' },
          { to: '/callcenter/report', label: 'Report' },
        ],
      },
    ];
    if (has('Agents'))
      sections.push({
        id: 'agenti',
        label: 'Agenti',
        items: [
          { to: '/agenti/calendario', label: 'Calendario' },
          { to: '/agenti/lavagna', label: 'Lavagna' },
          { to: '/agenti/report-lavagna', label: 'Report lavagna' },
        ],
      });
    sections.push({
      id: 'archivi',
      label: 'Archivi',
      items: CC_ARCHIVES.filter(has).map((n) => ({ to: `/m/${n}`, label: modules.find((m) => m.name === n)!.label })),
    });
    groups.push({ id: 'tnc', label: 'TNC', sections });
  } else if (has('AgentSlots')) {
    // il consulente vede solo la propria agenda, dove inserisce i suoi slot personali
    groups.push({ id: 'agenda', label: 'La mia agenda', items: [{ to: '/agenti/calendario', label: 'Calendario' }] });
  }
  groups.push({ id: 'rapporti', label: 'Rapporti', items: [{ to: '/reports', label: 'Rapporti' }] });
  if (me?.isAdmin)
    groups.push({
      id: 'impostazioni',
      label: 'Impostazioni',
      items: [
        { to: '/admin/modules', label: 'Moduli e campi' },
        { to: '/admin/users', label: 'Utenti' },
        { to: '/admin/roles', label: 'Ruoli e profili' },
        { to: '/admin/workflows', label: 'Workflow' },
      ],
    });

  // fisarmonica: un solo gruppo aperto alla volta, così il menu sta sempre nella schermata senza scorrimento
  const active = (i: Item) => (i.end ? pathname === i.to : pathname === i.to || pathname.startsWith(`${i.to}/`));
  const current = groups.find((g) => (g.items ?? g.sections!.flatMap((x) => x.items)).some(active))?.id;
  const currentSection = groups.flatMap((g) => g.sections ?? []).find((x) => x.items.some(active))?.id;
  const [open, setOpen] = useState<string | null>(null);
  const [openSection, setOpenSection] = useState<string | null>(null);
  const shown = open ?? current ?? null;
  const shownSection = openSection ?? currentSection ?? null;
  const links = (items: Item[]) =>
    items.map((i) => (
      <NavLink key={i.to} to={i.to} end={i.end}>
        {i.label}
      </NavLink>
    ));

  return (
    <div className="shell">
      <aside className="sidebar">
        <Link to="/" className="brand" aria-label="3G Trade - vai alla panoramica">
          <img src="/logo.svg" alt="3G Trade" />
        </Link>
        <nav>
          <NavLink to="/" end>
            Panoramica
          </NavLink>
          {has('Activities') && <NavLink to="/calendar">Calendario</NavLink>}
          {groups.map((g) => (
            <div key={g.id} className={`nav-group${g.id === 'tnc' ? ' tnc' : ''}`}>
              <button type="button" className="nav-toggle" aria-expanded={shown === g.id} onClick={() => setOpen(shown === g.id ? '' : g.id)}>
                <span>{g.label}</span>
                <span aria-hidden>{shown === g.id ? '▾' : '▸'}</span>
              </button>
              {shown === g.id && (
                <div className="nav-sub">
                  {g.items && links(g.items)}
                  {g.sections?.map((sec) => (
                    <div key={sec.id}>
                      <button type="button" className="nav-toggle nav-toggle-sub" aria-expanded={shownSection === sec.id} onClick={() => setOpenSection(shownSection === sec.id ? '' : sec.id)}>
                        <span>{sec.label}</span>
                        <span aria-hidden>{shownSection === sec.id ? '▾' : '▸'}</span>
                      </button>
                      {shownSection === sec.id && <div className="nav-sub nav-sub-2">{links(sec.items)}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </nav>
        <div className="user-box">
          <div>
            <strong>
              {me?.firstName} {me?.lastName}
            </strong>
          </div>
          <div className="muted small">
            {me?.role} · {me?.tenantName}
          </div>
          <NavLink to="/password" className="small">
            Cambia password
          </NavLink>{' '}
          ·{' '}
          <button className="link small" onClick={logout}>
            Esci
          </button>
        </div>
      </aside>
      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}
