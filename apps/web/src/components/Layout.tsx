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

  const groups: { id: string; label: string; items: Item[] }[] = [];
  const crm = modules.filter((m) => !CC_MODULES.includes(m.name));
  if (crm.length) groups.push({ id: 'crm', label: 'Vendite e anagrafiche', items: crm.map((m) => ({ to: `/m/${m.name}`, label: m.label })) });
  if (has('Calls')) {
    groups.push({
      id: 'cc',
      label: 'Call center',
      items: [
        { to: '/callcenter', label: 'Dashboard operatore', end: true },
        { to: '/callcenter/nuovo-lead', label: 'Inserimento lead' },
        { to: '/callcenter/riepilogo', label: 'Riepilogo chiamate' },
        { to: '/callcenter/zone', label: 'Ricerca per zona' },
        { to: '/callcenter/report', label: 'Report' },
      ],
    });
    if (has('Agents'))
      groups.push({
        id: 'agenti',
        label: 'Agenti',
        items: [
          { to: '/agenti/calendario', label: 'Calendario' },
          { to: '/agenti/lavagna', label: 'Lavagna' },
          { to: '/agenti/report-lavagna', label: 'Report lavagna' },
        ],
      });
    groups.push({
      id: 'archivi',
      label: 'Archivi call center',
      items: CC_ARCHIVES.filter(has).map((n) => ({ to: `/m/${n}`, label: modules.find((m) => m.name === n)!.label })),
    });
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
  const current = groups.find((g) => g.items.some((i) => (i.end ? pathname === i.to : pathname === i.to || pathname.startsWith(`${i.to}/`))))?.id;
  const [open, setOpen] = useState<string | null>(null);
  const shown = open ?? current ?? null;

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
            <div key={g.id} className={`nav-group${g.id === 'cc' || g.id === 'agenti' || g.id === 'archivi' ? ' tnc' : ''}`}>
              <button type="button" className="nav-toggle" aria-expanded={shown === g.id} onClick={() => setOpen(shown === g.id ? '' : g.id)}>
                <span>{g.label}</span>
                <span aria-hidden>{shown === g.id ? '▾' : '▸'}</span>
              </button>
              {shown === g.id && (
                <div className="nav-sub">
                  {g.items.map((i) => (
                    <NavLink key={i.to} to={i.to} end={i.end}>
                      {i.label}
                    </NavLink>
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
