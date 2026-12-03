/**
 * LMSChangePassword — forced password-change gate.
 *
 * Reached after a login whose response has `mustChangePassword: true`
 * (currently: anyone signing in for the first time after a Company Admin
 * reset their password). Per the backend, the server doesn't block other
 * routes on this flag itself — `requireAuth` in App.tsx redirects here
 * whenever it sees the flag set, so this page is the only enforcement.
 */

import { useState } from "react";
import { Lock, Eye, EyeOff, ShieldCheck, Loader2, AlertCircle } from "lucide-react";
import { useLocation } from "wouter";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useLMS } from "./LMSContext";
import { changePassword, ApiError } from "@/lib/api";

const inputWrapper = "relative";
const inputIconClass = "absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400 pointer-events-none";

export default function LMSChangePassword() {
  const { user, refreshProfile, logout } = useLMS();
  const [, navigate] = useLocation();

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError("New password must be at least 8 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("New password and confirmation don't match.");
      return;
    }
    if (!user?.id) return;

    setIsPending(true);
    try {
      await changePassword(user.id, { currentPassword, newPassword, confirmPassword });
      toast.success("Password changed — you're all set.");
      await refreshProfile();
      navigate("/lms/dashboard");
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Couldn't change the password. Try again.");
    } finally {
      setIsPending(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-[#0F1C2E] px-4">
      <div className="w-full max-w-md bg-white rounded-2xl shadow-xl p-8">
        <div className="flex flex-col items-center text-center mb-6">
          <div className="w-12 h-12 rounded-xl bg-[#0047AB]/10 flex items-center justify-center mb-3">
            <ShieldCheck className="w-6 h-6 text-[#0047AB]" />
          </div>
          <h1 className="font-display font-extrabold text-[#0F1C2E] text-xl uppercase">Set a New Password</h1>
          <p className="text-gray-500 text-sm mt-1.5">
            Your password was reset by an administrator. Enter the temporary password you were given, then choose a new one.
          </p>
        </div>

        {error && (
          <div className="mb-4 flex items-start gap-2 rounded-lg bg-red-50 border border-red-100 px-3 py-2.5 text-red-600 text-xs">
            <AlertCircle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="current-password" className="text-gray-600 text-xs font-semibold uppercase tracking-wide">
              Temporary Password
            </Label>
            <div className={inputWrapper}>
              <Lock className={inputIconClass} />
              <Input
                id="current-password"
                type={showCurrent ? "text" : "password"}
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Password you signed in with"
                required
                className="pl-10 pr-10"
              />
              <button
                type="button"
                onClick={() => setShowCurrent((s) => !s)}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                {showCurrent ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="new-password" className="text-gray-600 text-xs font-semibold uppercase tracking-wide">
              New Password
            </Label>
            <div className={inputWrapper}>
              <Lock className={inputIconClass} />
              <Input
                id="new-password"
                type={showNew ? "text" : "password"}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="At least 8 characters"
                required
                minLength={8}
                className="pl-10 pr-10"
              />
              <button
                type="button"
                onClick={() => setShowNew((s) => !s)}
                className="absolute right-3.5 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
              >
                {showNew ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="confirm-password" className="text-gray-600 text-xs font-semibold uppercase tracking-wide">
              Confirm New Password
            </Label>
            <div className={inputWrapper}>
              <Lock className={inputIconClass} />
              <Input
                id="confirm-password"
                type={showNew ? "text" : "password"}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Retype the new password"
                required
                minLength={8}
                className="pl-10"
              />
            </div>
          </div>

          <Button
            type="submit"
            disabled={isPending}
            className="w-full h-auto py-3 bg-[#0047AB] hover:bg-[#1E90FF] text-white font-bold text-sm uppercase tracking-wide gap-2"
          >
            {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : "Change Password"}
          </Button>

          <button
            type="button"
            onClick={() => { logout(); navigate("/lms/login"); }}
            className="w-full text-center text-xs text-gray-400 hover:text-gray-600 transition-colors"
          >
            Sign out instead
          </button>
        </form>
      </div>
    </div>
  );
}
