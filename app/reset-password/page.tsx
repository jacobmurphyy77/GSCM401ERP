import type { Metadata } from "next";
import { PasswordReset } from "@/src/components/password-reset";

export const metadata: Metadata = {
  title: "Reset your password | Wasatch Cycle Works",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default function ResetPasswordPage() {
  return <PasswordReset/>;
}
