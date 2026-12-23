import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { AuthProvider, useAuth } from "@/contexts/AuthContext";
import { shouldShowChat } from "@/lib/chatVisibility";
import { LanguageProvider } from "@/i18n/LanguageContext";
import AuthGuard from "@/components/auth/AuthGuard";
import { ChatWidget } from "@/components/chat/ChatWidget";
import Index from "./pages/Index";
import NotFound from "./pages/NotFound";
import Login from "./pages/Login";
import RequestAccess from "./pages/RequestAccess";
import ResetPassword from "./pages/ResetPassword";
import AdminUsers from "./pages/AdminUsers";
import Docs from "./pages/Docs";
import Dashboard from "./pages/Dashboard";
import Projects from "./pages/Projects";
import Team from "./pages/Team";
import Analytics from "./pages/Analytics";
import Settings from "./pages/Settings";
import ProjectEditor from "./pages/ProjectEditor";
import EmbedViewer from "./pages/EmbedViewer";
import FeaturedProjectsAdmin from "./pages/FeaturedProjectsAdmin";
import SiteContentAdmin from "./pages/SiteContentAdmin";
import GitHubCallback from "./pages/GitHubCallback";

const queryClient = new QueryClient();

// The chatbot is an internal tool: signed-in users only, and never over the embed viewer
const ChatWidgetGate = () => {
  const location = useLocation();
  const { user } = useAuth();
  if (!shouldShowChat(location.pathname, !!user)) return null;
  return <ChatWidget />;
};

// Main application component with proper provider hierarchy
const App = () => (
  <QueryClientProvider client={queryClient}>
    <LanguageProvider>
      <AuthProvider>
        <TooltipProvider>
          <Toaster />
          <Sonner />
          <BrowserRouter>
            <Routes>
              <Route path="/" element={<Index />} />
              <Route path="/login" element={<Login />} />
              <Route path="/solicitar-acceso" element={<RequestAccess />} />
              <Route path="/register" element={<Navigate to="/solicitar-acceso" replace />} />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="/docs" element={<Docs />} />
              <Route path="/docs/:section/:article" element={<Docs />} />
              <Route path="/dashboard" element={<AuthGuard><Dashboard /></AuthGuard>} />
              <Route path="/dashboard/projects" element={<AuthGuard><Projects /></AuthGuard>} />
              <Route path="/dashboard/projects/:id" element={<AuthGuard><ProjectEditor /></AuthGuard>} />
              <Route path="/dashboard/team" element={<AuthGuard><Team /></AuthGuard>} />
              <Route path="/dashboard/analytics" element={<AuthGuard><Analytics /></AuthGuard>} />
              <Route path="/dashboard/settings" element={<AuthGuard><Settings /></AuthGuard>} />
              <Route path="/dashboard/users" element={<AuthGuard><AdminUsers /></AuthGuard>} />
              <Route path="/dashboard/featured" element={<AuthGuard><FeaturedProjectsAdmin /></AuthGuard>} />
              <Route path="/dashboard/site" element={<AuthGuard><SiteContentAdmin /></AuthGuard>} />
              <Route path="/view/*" element={<EmbedViewer />} />
              <Route path="/api/github/callback" element={<GitHubCallback />} />
              <Route path="*" element={<NotFound />} />
            </Routes>
            <ChatWidgetGate />
          </BrowserRouter>
        </TooltipProvider>
      </AuthProvider>
    </LanguageProvider>
  </QueryClientProvider>
);

export default App;
