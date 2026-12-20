import { CircleAlert } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";

export function ErrorAlert({ message, retry }: { message: string; retry?: string }) {
  return (
    <Alert variant="destructive">
      <CircleAlert aria-hidden />
      <AlertDescription>
        {message}
        {retry && <a className="underline underline-offset-4" href={retry}>Retry</a>}
      </AlertDescription>
    </Alert>
  );
}
