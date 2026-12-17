import { ResponsiveTables } from './ResponsiveTables';
import { analisiEnergeticaUrl } from '../analisi';
import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { useSession } from '../session';

/** Moduli della parte TNC (call center): non compaiono nell'elenco del CRM. */
const CC_MODULES = ['Calls', 'Zones', 'CallOperators', 'Agents', 'AgentSlots', 'CallScripts', 'MessageTemplates', 'CallOutcomes', 'CallSettings'];

type Item = { to: string; label: string; end?: boolean };

function UserBox() {
  const { me, logout } = useSession();
  return (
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
  );
}

const Logo = ({ className }: { className: string }) => (
  <Link to="/" className={className} aria-label="3G Trade - vai alla panoramica">
    <img src="/logo.svg" alt="3G Trade" />
  </Link>
);

/** Schermata della parte TNC: menu orizzontale in alto, come nel call center originale. */
function TncShell() {
  const { me, modules } = useSession();
  const { pathname } = useLocation();
  const has = (n: string) => modules.some((m) => m.name === n);
  const [open, setOpen] = useState<string | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setOpen(null);
    setNavOpen(false);
  }, [pathname]);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (bar.current && !bar.current.contains(e.target as Node)) setOpen(null);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const menus: { id: string; label: string; items: Item[] }[] = [
    {
      id: 'cc',
      label: 'Call center',
      items: [
        { to: '/callcenter', label: 'Dashboard operatore', end: true },
        { to: '/callcenter/nuovo-lead', label: 'Inserimento lead' },
        { to: '/callcenter/liste', label: 'Carica Liste aziende' },
        ...(me?.canProspect ? [{ to: '/callcenter/cerca-aziende', label: 'Cerca per zona e tipologia' }] : []),
        { to: '/callcenter/riepilogo', label: 'Riepilogo chiamate call center' },
        ...(has('CustomerCareCalls') ? [{ to: '/callcenter/riepilogo-customer-care', label: 'Riepilogo chiamate customer care' }] : []),
        { to: '/callcenter/zone', label: 'Ricerca per zona' },
        { to: '/callcenter/report', label: 'Report' },
      ],
    },
  ];
  if (has('Agents'))
    menus.push({
      id: 'agenti',
      label: 'Agenti',
      items: [
        { to: '/agenti/calendario', label: 'Calendario' },
        { to: '/agenti/lavagna', label: 'Lavagna' },
        { to: '/agenti/report-lavagna', label: 'Report lavagna' },
      ],
    });
  menus.push({
    id: 'archivi',
    label: 'Archivi di base',
    items: [
      { to: '/callcenter/archivi', label: 'Tutti gli archivi', end: true },
      { to: '/callcenter/archivi/calendario', label: 'Calendario agenti' },
      ...(has('Zones') ? [{ to: '/callcenter/archivi/modelli-zone', label: 'Modelli zone' }] : []),
      ...(has('CallOperators') ? [{ to: '/callcenter/archivi/operatori', label: 'Operatori' }] : []),
      ...(has('CallSettings') ? [{ to: '/callcenter/archivi/parametri', label: 'Parametri' }] : []),
      ...['CallScripts', 'MessageTemplates', 'CallOutcomes', 'Agents'].filter(has).map((n) => ({ to: `/m/${n}`, label: modules.find((m) => m.name === n)!.label })),
    ],
  });
  const isActive = (i: Item) => (i.end ? pathname === i.to : pathname === i.to || pathname.startsWith(`${i.to}/`));

  return (
    <div className="tnc-shell">
      <header className={`tnc-top${navOpen ? ' nav-open' : ''}`} ref={bar}>
        <Logo className="tnc-logo" />
        <span className="tnc-title">TNC · Call center</span>
        <button type="button" className="tnc-burger" aria-label="Menu" aria-expanded={navOpen} onClick={() => setNavOpen(!navOpen)}>
          {navOpen ? '✕' : '☰'}
        </button>
        <nav className="tnc-nav" aria-label="Menu TNC">
          {menus.map((m) => (
            <div key={m.id} className={`tnc-menu${open === m.id ? ' open' : ''}${m.items.some(isActive) ? ' current' : ''}`}>
              <button type="button" aria-expanded={open === m.id} onClick={() => setOpen(open === m.id ? null : m.id)}>
                {m.label} <span aria-hidden>▾</span>
              </button>
              {open === m.id && (
                <div className="tnc-drop">
                  {m.items.map((i) => (
                    <NavLink key={i.to} to={i.to} end={i.end}>
                      {i.label}
                    </NavLink>
                  ))}
                </div>
              )}
            </div>
          ))}
        </nav>
        <div className="tnc-right">
          <Link to="/" className="tnc-back">
            ← Torna al CRM
          </Link>
          <span className="tnc-user">
            {me?.firstName} {me?.lastName}
          </span>
        </div>
      </header>
      <main className="tnc-content">
        <Outlet />
      </main>
      <ResponsiveTables />
    </div>
  );
}

export function Layout() {
  const { me, modules } = useSession();
  const { pathname } = useLocation();
  const has = (n: string) => modules.some((m) => m.name === n);
  const [sideOpen, setSideOpen] = useState(false);
  useEffect(() => setSideOpen(false), [pathname]);

  const inTnc =
    has('Calls') &&
    (pathname.startsWith('/callcenter') || pathname.startsWith('/agenti') || CC_MODULES.some((n) => pathname === `/m/${n}` || pathname.startsWith(`/m/${n}/`)));
  if (inTnc) return <TncShell />;

  return (
    <div className="shell">
      <aside className={`sidebar${sideOpen ? ' open' : ''}`}>
        <div className="side-head">
          <Logo className="brand" />
          <button type="button" className="side-burger" aria-label="Menu" aria-expanded={sideOpen} onClick={() => setSideOpen(!sideOpen)}>
            {sideOpen ? '✕' : '☰'}
          </button>
        </div>
        <nav>
          <NavLink to="/" end>
            Panoramica
          </NavLink>
          {has('Activities') && <NavLink to="/calendar">Calendario</NavLink>}
          {has('Calls') && (
            <NavLink to="/callcenter" className="nav-tnc">
              TNC · Call center
            </NavLink>
          )}
          {!has('Calls') && has('AgentSlots') && <NavLink to="/agenti/calendario">La mia agenda</NavLink>}
          <a className="nav-ext" href={analisiEnergeticaUrl()} target="_blank" rel="noopener noreferrer">
            Analisi Energetica ↗
          </a>
          <NavLink to="/reports">Rapporti</NavLink>
          {modules
            .filter((m) => !CC_MODULES.includes(m.name))
            .map((m) => (
              <NavLink key={m.name} to={`/m/${m.name}`}>
                {m.label}
              </NavLink>
            ))}
          {me?.isAdmin && (
            <>
              <div className="nav-section">Impostazioni</div>
              <NavLink to="/admin/modules">Moduli e campi</NavLink>
              <NavLink to="/admin/users">Utenti</NavLink>
              <NavLink to="/admin/roles">Ruoli e profili</NavLink>
              <NavLink to="/admin/workflows">Workflow</NavLink>
            </>
          )}
        </nav>
        <UserBox />
      </aside>
      <main className="content">
        <Outlet />
      </main>
      <ResponsiveTables />
    </div>
  );
}
