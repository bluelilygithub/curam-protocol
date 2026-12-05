import React, { useEffect, useState } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import ThemeProvider from './providers/ThemeProvider';
import { IconProvider } from './providers/IconProvider';
import Layout from './components/Layout';
import FeatureRoute from './components/FeatureRoute';
import ProjectList from './pages/ProjectList';
import ProjectDetail from './pages/ProjectDetail';
import ChatPage from './pages/ChatPage';
import SettingsPage from './pages/SettingsPage';
import HomePage from './pages/HomePage';
import SuggestionsPage from './pages/SuggestionsPage';
import UserGuidePage from './pages/UserGuidePage';
import AdminPage from './pages/AdminPage';
import MobileDashboard from './pages/MobileDashboard';
import ChatHistoryPage from './pages/ChatHistoryPage';
import TasksPage from './pages/TasksPage';
import GoalsPage from './pages/GoalsPage';
import NotesPage from './pages/NotesPage';
import TalkPage from './pages/TalkPage';
import FinancePage from './pages/FinancePage';
import ClientsPage from './pages/ClientsPage';
import ClientDetailPage from './pages/ClientDetailPage';
import ClientProjectsPage from './pages/ClientProjectsPage';
import ClientProjectPage from './pages/ClientProjectPage';
import UsagePage from './pages/UsagePage';
import MoodPage from './pages/MoodPage';
import SharedTaskPage from './pages/SharedTaskPage';
import NewsDigestPage from './pages/NewsDigestPage';
import SharesPage from './pages/SharesPage';
import YoutubePage from './pages/YoutubePage';
import GraphicsPage from './pages/GraphicsPage';
import FontsPage from './pages/FontsPage';
import VideosPage from './pages/VideosPage';
import PresentationsPage from './pages/PresentationsPage';
import SketchbookPage from './pages/SketchbookPage';
import PlansPage from './pages/PlansPage';
import TicketsPage from './pages/TicketsPage';
import DrawingsPage from './pages/DrawingsPage'; // the Excalidraw editor itself is loaded only when a drawing is opened (drawings/loadExcalidraw.js)
import MusicPage from './pages/MusicPage';
import RecipesPage from './pages/RecipesPage';
import MeasurementsPage from './pages/MeasurementsPage';
import PcHealthPage from './pages/PcHealthPage';
import ChangelogPage from './pages/ChangelogPage';
import PonytailPage from './pages/PonytailPage';
import CodeMapPage from './pages/CodeMapPage';
import StoneVisualiserPage from './pages/StoneVisualiserPage';
import SkillScanPage from './pages/SkillScanPage';
import SkillsPage from './pages/SkillsPage';
import PcLinkPage from './pages/PcLinkPage';
import PdfPage from './pages/PdfPage';
import DomainsPage from './pages/DomainsPage';
import ProductScoutPage from './pages/ProductScoutPage';
import PropertyScenarioPage from './pages/PropertyScenarioPage';
import DocumentRedactionPage from './pages/DocumentRedactionPage';
import ContractReviewPage from './pages/ContractReviewPage';
import TranslatePage from './pages/TranslatePage';
import GuitarPage from './pages/GuitarPage';
import GamesPage from './pages/GamesPage';
import SeoPage from './pages/SeoPage';
import SeoAuditPage from './pages/SeoAuditPage';
import HtmlAuditPage from './pages/HtmlAuditPage';
import AiVisibilityPage from './pages/AiVisibilityPage';
import WebExtractorPage from './pages/WebExtractorPage';
import BurnerMailPage from './pages/BurnerMailPage';
import DnsLookupPage from './pages/DnsLookupPage';
import BipPage from './pages/BipPage';
import LiveTvPage from './pages/LiveTvPage';
import EmailFollowUpPage from './pages/EmailFollowUpPage';
import PasswordVaultPage from './pages/PasswordVaultPage';
import TopicResearchPage from './pages/TopicResearchPage';
import FitnessPage from './pages/FitnessPage';
import BrowserAgentPage from './pages/BrowserAgentPage';
import BrowserAgentArchivePage from './pages/BrowserAgentArchivePage';
import BrowserAgentSettingsPage from './pages/BrowserAgentSettingsPage';
import RestylePage from './pages/RestylePage';
import DevicePreviewPage from './pages/DevicePreviewPage';
import SearchConsolePage from './pages/SearchConsolePage';
import SerpTrackerPage from './pages/SerpTrackerPage';
import WellbeingPage from './pages/WellbeingPage';
import GmailIntelPage from './pages/GmailIntelPage';
import ExpenseReviewPage from './pages/ExpenseReviewPage';
import RoomPlannerPage from './pages/RoomPlannerPage';
import GardenPlannerPage from './pages/GardenPlannerPage';
import RouteTracerPage from './pages/RouteTracerPage';
import DocComparePage from './pages/DocComparePage';
import HtmlContentCheckPage from './pages/HtmlContentCheckPage';
import DesignLifterPage from './pages/DesignLifterPage';
import CellarPlannerPage from './pages/CellarPlannerPage';
import StudentCardsChatPage from './pages/StudentCardsChatPage';
import StudentSavedDecksPage from './pages/StudentSavedDecksPage';
import StudentQuizLayout from './pages/studentQuiz/StudentQuizLayout';
import QuizDashboard from './pages/studentQuiz/QuizDashboard';
import QuizLibrary from './pages/studentQuiz/QuizLibrary';
import QuizTakePicker from './pages/studentQuiz/QuizTakePicker';
import QuizTake from './pages/studentQuiz/QuizTake';
import QuizResultsList from './pages/studentQuiz/QuizResultsList';
import QuizResults from './pages/studentQuiz/QuizResults';
import LoginPage from './pages/LoginPage';
import ResetPasswordPage from './pages/ResetPasswordPage';
import AuthGuard from './components/AuthGuard';
import SearchPalette from './components/SearchPalette';
import { openNewChatModal } from './utils/openNewChatModal';
import KeyboardShortcutsModal from './components/KeyboardShortcutsModal';
import ProcessingModal from './components/ProcessingModal';
import NewChatModalHost from './components/NewChatModalHost';
import useAuthStore from './store/authStore';

// Where Vault opens, set by an admin per member or for everyone (user.landing from /api/auth/me): an app path
// or an https link. Used once per sign-in per tab, so the logo and Home still get you back to the home page.
const LANDING_DONE_KEY = 'vault:landing-done';
function landingPending(landing, token) {
  if (!landing) return false;
  try { return sessionStorage.getItem(LANDING_DONE_KEY) !== token; } catch { return false; }
}

function HomeRoute() {
  const isAccountant = useAuthStore((s) => s.user?.isAccountant);
  const landing = useAuthStore((s) => s.user?.landing);
  const token = useAuthStore((s) => s.token);
  const pending = landingPending(landing, token);
  useEffect(() => {
    if (!pending) return;
    try { sessionStorage.setItem(LANDING_DONE_KEY, token); } catch { /* private window */ }
    if (!landing.startsWith('/')) window.location.replace(landing);
  }, [pending, landing, token]);
  if (isAccountant) return <Navigate to="/finance" replace />; // accountant logins only see Finance
  if (landing === '/home') return <Navigate to="/home" replace />; // Home is the home page: the address and the logo always open it
  if (pending) return landing.startsWith('/') ? <Navigate to={landing} replace /> : null;
  const isMobile = typeof window !== 'undefined' && window.innerWidth < 640;
  return isMobile ? <Navigate to="/mobile-dashboard" replace /> : <ProjectList />;
}

function AdminRoute() {
  const { user } = useAuthStore();
  return user?.isAdmin ? <AdminPage /> : <Navigate to="/" replace />;
}

function App() {
  const [showShortcuts, setShowShortcuts] = useState(false);

  useEffect(() => {
    const handler = (e) => {
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.key === '/') {
        e.preventDefault();
        setShowShortcuts(v => !v);
      }
      if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        document.dispatchEvent(new CustomEvent('vault:toggle-sidebar'));
      }
      if (e.key === 'n' || e.key === 'N') {
        e.preventDefault();
        const path = window.location.pathname || '';
        const match = path.match(/^\/projects\/(\d+)\/chat/);
        if (match?.[1]) {
          openNewChatModal({ defaultMode: 'project', defaultProjectId: match[1] });
        } else {
          openNewChatModal({ defaultMode: 'quick' });
        }
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, []);

  return (
    <ThemeProvider>
      <IconProvider>
        <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
          <SearchPalette />
          <ProcessingModal />
          <NewChatModalHost />
          {showShortcuts && <KeyboardShortcutsModal onClose={() => setShowShortcuts(false)} />}
          <Routes>
            <Route path="/login" element={<LoginPage />} />
            <Route path="/reset-password" element={<ResetPasswordPage />} />
            <Route path="/register" element={<Navigate to="/login" replace />} />
            <Route path="/shared/task/:token" element={<SharedTaskPage />} />
            <Route element={<AuthGuard><Layout /></AuthGuard>}>
              <Route index element={<HomeRoute />} />
              <Route path="/mobile-dashboard" element={<MobileDashboard />} />
              <Route path="/projects/:id" element={<ProjectDetail />} />
              <Route path="/projects/:id/chat" element={<ChatPage />} />
              <Route path="/chat" element={<ChatPage general />} />
              <Route path="/student/quiz" element={<StudentQuizLayout />}>
                <Route index element={<QuizDashboard />} />
                <Route path="library" element={<QuizLibrary />} />
                <Route path="take" element={<QuizTakePicker />} />
                <Route path="take/:quizId" element={<QuizTake />} />
                <Route path="results" element={<QuizResultsList />} />
                <Route path="results/:attemptId" element={<QuizResults />} />
              </Route>
              <Route path="/student/cards" element={<StudentCardsChatPage />} />
              <Route path="/student/saved-decks" element={<StudentSavedDecksPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/suggestions" element={<SuggestionsPage />} />
              <Route path="/guide" element={<UserGuidePage />} />
              <Route path="/admin" element={<AdminRoute />} />
              <Route path="/history" element={<ChatHistoryPage />} />
              <Route path="/tasks" element={<TasksPage />} />
              <Route path="/goals" element={<GoalsPage />} />
              <Route path="/notes" element={<NotesPage />} />
              <Route path="/talk" element={<TalkPage />} />
              <Route path="/clients" element={<ClientsPage />} />
              <Route path="/clients/:id" element={<ClientDetailPage />} />
              <Route path="/client-projects" element={<ClientProjectsPage />} />
              <Route path="/client-projects/:id" element={<ClientProjectPage />} />
              <Route path="/pipeline" element={<Navigate to="/clients?view=pipeline" replace />} />
              <Route path="/finance" element={<FinancePage />} />
              <Route path="/usage" element={<UsagePage />} />
              <Route path="/mood" element={<MoodPage />} />
              <Route path="/news-digest" element={<NewsDigestPage />} />
              <Route path="/shares" element={<SharesPage />} />
              <Route path="/youtube" element={<YoutubePage />} />
              <Route path="/graphics" element={<GraphicsPage />} />
              <Route path="/fonts" element={<FontsPage />} />
              <Route path="/videos" element={<VideosPage />} />
              <Route path="/presentations" element={<PresentationsPage />} />
              <Route path="/presentations/:id" element={<PresentationsPage />} />
              <Route path="/drawings" element={<DrawingsPage />} />
              <Route path="/drawings/:id" element={<DrawingsPage />} />
              <Route path="/sketchbook" element={<SketchbookPage />} />
              <Route path="/sketchbook/:id" element={<SketchbookPage />} />
              <Route path="/plans" element={<PlansPage />} />
              <Route path="/plans/:id" element={<PlansPage />} />
              <Route path="/plans/draft/:draftId" element={<PlansPage />} />
              <Route path="/home" element={<HomePage />} />
              <Route path="/tickets" element={<TicketsPage />} />
              <Route path="/tickets/:id" element={<TicketsPage />} />
              <Route path="/music" element={<MusicPage />} />
              <Route path="/recipes" element={<RecipesPage />} />
              <Route path="/measurements" element={<MeasurementsPage />} />
              <Route path="/burner-mail" element={<BurnerMailPage />} />
              <Route path="/burner-mail/:id" element={<BurnerMailPage />} />
              <Route path="/dns-lookup" element={<DnsLookupPage />} />
              <Route path="/bip" element={<BipPage />} />
              <Route path="/bip/:id" element={<BipPage />} />
              <Route path="/live-tv" element={<LiveTvPage />} />
              <Route path="/email-follow-up" element={<EmailFollowUpPage />} />
              <Route path="/password-vault" element={<PasswordVaultPage />} />
              <Route path="/topic-research" element={<TopicResearchPage />} />
              <Route path="/pc-health" element={<PcHealthPage />} />
              <Route path="/changelog" element={<ChangelogPage />} />
              <Route path="/ponytail" element={<PonytailPage />} />
              <Route path="/code-map" element={<CodeMapPage />} />
              <Route path="/stone" element={<StoneVisualiserPage />} />
              <Route path="/skill-scan" element={<SkillScanPage />} />
              <Route path="/skills" element={<SkillsPage />} />
              <Route path="/pc-link" element={<PcLinkPage />} />
              <Route path="/pdf" element={<PdfPage />} />
              <Route path="/domains" element={<DomainsPage />} />
              <Route path="/product-scout" element={<ProductScoutPage />} />
              <Route path="/property-scenario" element={<PropertyScenarioPage />} />
              <Route path="/document-redaction" element={<DocumentRedactionPage />} />
              <Route path="/document-redaction/:jobId" element={<DocumentRedactionPage />} />
              <Route path="/contract-review" element={<ContractReviewPage />} />
              <Route path="/translate" element={<TranslatePage />} />
              <Route path="/guitar"    element={<GuitarPage />} />
              <Route path="/games" element={<GamesPage />} />
              <Route path="/games/:gameId" element={<GamesPage />} />
              <Route path="/google-ads" element={<SeoPage />} />
              <Route path="/google-ads/:id" element={<SeoPage />} />
              <Route path="/seo" element={<SeoAuditPage />} />
              <Route path="/seo/:id" element={<SeoAuditPage />} />
              <Route path="/search-console" element={<SearchConsolePage />} />
              <Route path="/serp-tracker" element={<SerpTrackerPage />} />
              <Route path="/html" element={<HtmlAuditPage />} />
              <Route path="/html/:id" element={<HtmlAuditPage />} />
              <Route path="/ai-visibility" element={<AiVisibilityPage />} />
              <Route path="/ai-visibility/:id" element={<AiVisibilityPage />} />
              <Route path="/web-extractor" element={<WebExtractorPage />} />
              <Route path="/fitness" element={<FitnessPage />} />
              <Route path="/browser-agent" element={<BrowserAgentPage />} />
              <Route path="/browser-agent/archive" element={<BrowserAgentArchivePage />} />
              <Route path="/browser-agent/settings" element={<BrowserAgentSettingsPage />} />
              <Route path="/restyle" element={<RestylePage />} />
              <Route path="/device-preview" element={<DevicePreviewPage />} />
              <Route path="/wellbeing" element={<WellbeingPage />} />
              <Route path="/gmail-intel" element={<GmailIntelPage />} />
              <Route path="/expense-review" element={<ExpenseReviewPage />} />
              <Route path="/room-planner" element={<RoomPlannerPage />} />
              <Route path="/garden-planner" element={<GardenPlannerPage />} />
              <Route path="/route-tracer" element={<RouteTracerPage />} />
              <Route path="/doc-compare" element={<FeatureRoute feature="docCompare"><DocComparePage /></FeatureRoute>} />
              <Route path="/html-content-check" element={<FeatureRoute feature="htmlContentCheck"><HtmlContentCheckPage /></FeatureRoute>} />
              <Route path="/design-lifter" element={<FeatureRoute feature="designLifter"><DesignLifterPage /></FeatureRoute>} />
              <Route path="/cellar-planner" element={<CellarPlannerPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </IconProvider>
    </ThemeProvider>
  );
}

export default App;
