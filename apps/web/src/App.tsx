import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout } from './components/Layout';
import { AdminModules } from './pages/admin/AdminModules';
import { AdminRoles } from './pages/admin/AdminRoles';
import { AdminUsers } from './pages/admin/AdminUsers';
import { AdminWorkflows } from './pages/admin/AdminWorkflows';
import { WorkflowEditor } from './pages/admin/WorkflowEditor';
import { Calendar } from './pages/Calendar';
import { CallCenter, CallDetail, CallPage } from './pages/CallCenter';
import { AgentBoard, BoardReport } from './pages/callcenter/AgentPages';
import { AgentCalendar } from './pages/callcenter/AgentCalendar';
import { ArchivesHub, CalendarSettings, CallParams, OperatorsList, ZoneModels } from './pages/callcenter/Archives';
import { CustomerCareNew, CustomerCareSummary } from './pages/callcenter/CustomerCare';
import { NewLead } from './pages/callcenter/NewLead';
import { SearchCompanies } from './pages/callcenter/SearchCompanies';
import { LoadLists } from './pages/callcenter/LoadLists';
import { CallReports, ReportPage } from './pages/callcenter/Reports';
import { CallSummary } from './pages/callcenter/Summary';
import { ZoneSearch } from './pages/callcenter/ZoneSearch';
import { ChangePassword } from './pages/ChangePassword';
import { Home } from './pages/Home';
import { ListView } from './pages/ListView';
import { Login } from './pages/Login';
import { PrintView } from './pages/PrintView';
import { RecordForm } from './pages/RecordForm';
import { RecordView } from './pages/RecordView';
import { ReportEditor } from './pages/reports/ReportEditor';
import { ReportsList } from './pages/reports/ReportsList';
import { ReportView } from './pages/reports/ReportView';
import { useSession } from './session';

export function App() {
  const { me, loading } = useSession();
  if (loading) return <div className="center muted">Caricamento…</div>;
  if (!me) return <Login />;
  return (
    <Routes>
      <Route path="m/:module/:id/print" element={<PrintView />} />
      <Route element={<Layout />}>
        <Route index element={<Home />} />
        <Route path="calendar" element={<Calendar />} />
        <Route path="callcenter" element={<CallCenter />} />
        <Route path="callcenter/chiamata/:id" element={<CallPage />} />
        <Route path="callcenter/lead/:id" element={<CallPage kind="Leads" />} />
        <Route path="callcenter/storico/:id" element={<CallDetail />} />
        <Route path="callcenter/nuovo-lead" element={<NewLead />} />
        <Route path="callcenter/cerca-aziende" element={<SearchCompanies />} />
        <Route path="callcenter/liste" element={<LoadLists />} />
        <Route path="callcenter/riepilogo" element={<CallSummary />} />
        <Route path="callcenter/riepilogo-customer-care" element={<CustomerCareSummary />} />
        <Route path="callcenter/customer-care/nuova" element={<CustomerCareNew />} />
        <Route path="callcenter/report" element={<CallReports />} />
        <Route path="callcenter/report/:kind" element={<ReportPage />} />
        <Route path="callcenter/zone" element={<ZoneSearch />} />
        <Route path="callcenter/archivi" element={<ArchivesHub />} />
        <Route path="callcenter/archivi/calendario" element={<CalendarSettings />} />
        <Route path="callcenter/archivi/modelli-zone" element={<ZoneModels />} />
        <Route path="callcenter/archivi/operatori" element={<OperatorsList />} />
        <Route path="callcenter/archivi/parametri" element={<CallParams />} />
        <Route path="agenti/calendario" element={<AgentCalendar />} />
        <Route path="agenti/lavagna" element={<AgentBoard />} />
        <Route path="agenti/report-lavagna" element={<BoardReport />} />
        <Route path="password" element={<ChangePassword />} />
        <Route path="reports" element={<ReportsList />} />
        <Route path="reports/new" element={<ReportEditor />} />
        <Route path="reports/:id" element={<ReportView />} />
        <Route path="reports/:id/edit" element={<ReportEditor />} />
        <Route path="m/:module" element={<ListView />} />
        <Route path="m/:module/new" element={<RecordForm />} />
        <Route path="m/:module/:id" element={<RecordView />} />
        <Route path="m/:module/:id/edit" element={<RecordForm />} />
        {me.isAdmin && (
          <>
            <Route path="admin/modules" element={<AdminModules />} />
            <Route path="admin/users" element={<AdminUsers />} />
            <Route path="admin/roles" element={<AdminRoles />} />
            <Route path="admin/workflows" element={<AdminWorkflows />} />
            <Route path="admin/workflows/new" element={<WorkflowEditor />} />
            <Route path="admin/workflows/:id" element={<WorkflowEditor />} />
          </>
        )}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
