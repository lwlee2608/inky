"use client";

import { useSearchParams } from "next/navigation";

export default function LoginError() {
  const error = useSearchParams().get("error");
  if (!error) return null;
  return (
    <p role="alert">
      {error === "unavailable"
        ? "GitHub sign-in is not configured on this server."
        : "GitHub sign-in failed or expired. Please try again."}
    </p>
  );
}
