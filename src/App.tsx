import { Toaster } from "@/components/ui/sonner";
import { HelmetProvider } from "react-helmet-async";
import { TooltipProvider } from "@/components/ui/tooltip";
import NotFound from "@/pages/NotFound";
import { Route, Switch, useLocation } from "wouter";
import { useEffect, type ComponentType } from "react";
import { Loader2 } from "lucide-react";
import ErrorBoundary from "./components/ErrorBoundary";
import { ThemeProvider } from "./contexts/ThemeContext";
import Home from "./pages/Home";
import About from "./pages/About";
import Services from "./pages/Services";
import Training from "./pages/Training";
import Consultation from "./pages/Consultation";
import Contact from "./pages/Contact";
import OshaLanding from "./pages/OshaLanding";
import Blog, { ArticleDetail } from "./pages/Blog";
import LMSInfo from "./pages/LMSInfo";

// LMS Pages
import { LMSProvider, useLMS, type LMSRole } from "./pages/lms/LMSContext";
import LMSHome from "./pages/lms/LMSHome";
import LMSLogin from "./pages/lms/LMSLogin";
import LMSDashboard from "./pages/lms/LMSDashboard";
import LMSCourses from "./pages/lms/LMSCourses";
import LMSBuilder from "./pages/lms/LMSBuilder";
import LMSCoursePlayer from "./pages/lms/LMSCoursePlayer";
import LMSEmployees from "./pages/lms/LMSEmployees";
import LMSAnalytics from "./pages/lms/LMSAnalytics";
import LMSReports from "./pages/lms/LMSReports";
import LMSAssignments from "./pages/lms/LMSAssignments";
import LMSClients from "./pages/lms/LMSClients";
import LMSSettings from "./pages/lms/LMSSettings";
import LMSChangePassword from "./pages/lms/LMSChangePassword";
import LMSMyTraining from "./pages/lms/LMSMyTraining";
import LMSAbout from "./pages/lms/LMSAbout";
import LMSDemoEmployee from "./pages/lms/demo/LMSDemoEmployee";
import LMSDemoAdmin from "./pages/lms/demo/LMSDemoAdmin";
import LMSMagicVerify from "./pages/lms/LMSMagicVerify";
import LMSAdminCompanies from "./pages/lms/admin/LMSAdminCompanies";
import LMSAdminQuestions from "./pages/lms/admin/LMSAdminQuestions";
import LMSAdminConversations from "./pages/lms/admin/LMSAdminConversations";
import LMSAdminAnalytics from "./pages/lms/admin/LMSAdminAnalytics";
import LMSBilling from "./pages/lms/LMSBilling";
import LMSBillingSuccess from "./pages/lms/LMSBillingSuccess";
import LMSCourseBuilder from "./pages/lms/LMSCourseBuilder";
import LMSCourseLibrary from "./pages/lms/LMSCourseLibrary";
import LMSForms from "./pages/lms/LMSForms";
import LMSMyForms from "./pages/lms/LMSMyForms";
import LMSFormBuilder from "./pages/lms/LMSFormBuilder";

/**
 * Gates an LMS route behind a real signed-in session. Without this, signing
 * out (or never signing in) didn't stop a protected page from rendering —
 * only the API calls inside it would fail, not the page shell itself.
 *
 * `allowedRoles`, when given, additionally bounces anyone whose role isn't
 * in the list back to the dashboard — the sidebar already hides these
 * destinations per-role, but an employee could still reach them by typing
 * the URL directly, landing on an admin page that only half-works for them.
 */
const CHANGE_PASSWORD_PATH = "/lms/change-password";

function requireAuth<P extends object>(Component: ComponentType<P>, allowedRoles?: LMSRole[]) {
  return function Guarded(props: P) {
    const { isAuthenticated, isLoading, role, user } = useLMS();
    const [location, navigate] = useLocation();
    const roleAllowed = !allowedRoles || allowedRoles.includes(role);
    // The backend doesn't block other routes once `mustChangePassword` is
    // set — it just reports the flag — so this is the only place that's
    // actually enforced, catching a direct URL visit as well as a fresh login.
    const mustChangePassword = !!user?.mustChangePassword && location !== CHANGE_PASSWORD_PATH;

    useEffect(() => {
      if (isLoading) return;
      if (!isAuthenticated) navigate("/lms/login");
      else if (mustChangePassword) navigate(CHANGE_PASSWORD_PATH);
      else if (!roleAllowed) navigate("/lms/dashboard");
    }, [isLoading, isAuthenticated, mustChangePassword, roleAllowed, navigate]);

    if (isLoading) {
      return (
        <div className="min-h-screen flex items-center justify-center bg-[#0F1C2E]">
          <Loader2 className="w-8 h-8 animate-spin text-white" />
        </div>
      );
    }
    if (!isAuthenticated || mustChangePassword || !roleAllowed) return null;
    return <Component {...props} />;
  };
}

const ADMIN_ROLES: LMSRole[] = ["client-admin", "platform-admin"];

function ScrollToTop() {
  const [location] = useLocation();
  useEffect(() => {
    // If there's a hash in the URL, let the browser handle scrolling to the anchor.
    // Otherwise, scroll to the top of the page on every route change.
    if (!window.location.hash) {
      window.scrollTo({ top: 0, behavior: "instant" });
    }
  }, [location]);
  return null;
}

function Router() {
  // make sure to consider if you need authentication for certain routes
  return (
    <>
    <ScrollToTop />
    <Switch>
      {/* Main site routes */}
      <Route path="/" component={Home} />
      <Route path="/about" component={About} />
      <Route path="/services" component={Services} />
      <Route path="/training" component={Training} />
      <Route path="/consultation" component={Consultation} />
      <Route path="/contact" component={Contact} />
      <Route path="/osha-training-san-diego" component={OshaLanding} />
      <Route path="/blog" component={Blog} />
      <Route path="/blog/:slug">{(params) => <ArticleDetail slug={params.slug ?? ""} />}</Route>
      <Route path="/lms-platform" component={LMSInfo} />

      {/* LMS routes — public */}
      <Route path="/lms" component={LMSHome} />
      <Route path="/lms/login" component={LMSLogin} />
      <Route path="/lms/about" component={LMSAbout} />
      <Route path="/lms/demo/employee" component={LMSDemoEmployee} />
      <Route path="/lms/demo/admin" component={LMSDemoAdmin} />
      <Route path="/lms/magic" component={LMSMagicVerify} />

      {/* LMS routes — require a real signed-in session */}
      <Route path="/lms/change-password" component={requireAuth(LMSChangePassword)} />
      <Route path="/lms/dashboard" component={requireAuth(LMSDashboard)} />
      <Route path="/lms/courses" component={requireAuth(LMSCourses, ADMIN_ROLES)} />
      <Route path="/lms/course-library" component={requireAuth(LMSCourseLibrary, ADMIN_ROLES)} />
      <Route path="/lms/forms" component={requireAuth(LMSForms, ADMIN_ROLES)} />
      <Route path="/lms/my-forms" component={requireAuth(LMSMyForms)} />
      <Route path="/lms/forms/builder/:id" component={requireAuth(LMSFormBuilder, ADMIN_ROLES)} />
      <Route path="/lms/course-builder" component={requireAuth(LMSCourseBuilder, ADMIN_ROLES)} />
      <Route path="/lms/builder" component={requireAuth(LMSBuilder, ADMIN_ROLES)} />
      <Route path="/lms/builder/:courseId" component={requireAuth(LMSBuilder, ADMIN_ROLES)} />
      <Route path="/lms/course-player" component={requireAuth(LMSCoursePlayer)} />
      <Route path="/lms/courses/:id" component={requireAuth(LMSCoursePlayer)} />
      <Route path="/lms/employees" component={requireAuth(LMSEmployees, ADMIN_ROLES)} />
      <Route path="/lms/analytics" component={requireAuth(LMSAnalytics, ADMIN_ROLES)} />
      <Route path="/lms/reports" component={requireAuth(LMSReports, ADMIN_ROLES)} />
      <Route path="/lms/assignments" component={requireAuth(LMSAssignments, ADMIN_ROLES)} />
      <Route path="/lms/clients" component={requireAuth(LMSClients, ADMIN_ROLES)} />
      <Route path="/lms/settings" component={requireAuth(LMSSettings, ADMIN_ROLES)} />
      <Route path="/lms/billing" component={requireAuth(LMSBilling, ADMIN_ROLES)} />
      <Route path="/lms/billing/success" component={requireAuth(LMSBillingSuccess, ADMIN_ROLES)} />
      <Route path="/lms/my-training" component={requireAuth(LMSMyTraining)} />

      {/* Platform Admin routes — require a real signed-in session */}
      <Route path="/lms/admin/companies" component={requireAuth(LMSAdminCompanies)} />
      <Route path="/lms/admin/questions" component={requireAuth(LMSAdminQuestions)} />
      <Route path="/lms/admin/conversations" component={requireAuth(LMSAdminConversations)} />
      <Route path="/lms/admin/analytics" component={requireAuth(LMSAdminAnalytics)} />

      <Route path="/404" component={NotFound} />
      <Route component={NotFound} />
    </Switch>
    </>
  );
}

function App() {
  return (
    <HelmetProvider>
      <ErrorBoundary>
        <ThemeProvider defaultTheme="light">
          <TooltipProvider>
            <LMSProvider>
              <Toaster />
              <Router />
            </LMSProvider>
          </TooltipProvider>
        </ThemeProvider>
      </ErrorBoundary>
    </HelmetProvider>
  );
}

export default App;
