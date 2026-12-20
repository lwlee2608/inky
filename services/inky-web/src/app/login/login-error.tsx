"use client";

import { useSearchParams } from "next/navigation";
import { ErrorAlert } from "@/components/error-alert";

export default function LoginError() {
  const error = useSearchParams().get("error");
  if (!error) return null;
  const message = error === "unavailable"
    ? "GitHub sign-in is not configured on this server."
    : "GitHub sign-in failed or expired. Please try again.";
  return <ErrorAlert message={message} />;
}
