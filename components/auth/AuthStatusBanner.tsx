import React from "react";
import { AlertCircle, CheckCircle2, Info } from "lucide-react";

interface AuthStatusBannerProps {
  variant: "error" | "success" | "info";
  title?: string;
  message: string;
}

export const AuthStatusBanner: React.FC<AuthStatusBannerProps> = ({
  variant,
  title,
  message,
}) => {
  const styles =
    variant === "success"
      ? "bg-emerald-50/80 border-emerald-200 text-emerald-900"
      : variant === "info"
      ? "bg-slate-50 border-slate-200 text-slate-800"
      : "bg-red-50/80 border-red-200 text-red-900";

  const Icon =
    variant === "success"
      ? CheckCircle2
      : variant === "info"
      ? Info
      : AlertCircle;

  const iconColor =
    variant === "success"
      ? "text-emerald-600"
      : variant === "info"
      ? "text-slate-500"
      : "text-red-600";

  return (
    <div
      role={variant === "error" ? "alert" : "status"}
      className={`p-3.5 rounded-xl border flex items-start gap-2.5 text-xs leading-relaxed ${styles}`}
    >
      <Icon className={`w-4 h-4 shrink-0 mt-0.5 ${iconColor}`} />
      <div className="space-y-0.5">
        {title && <p className="font-semibold">{title}</p>}
        <p>{message}</p>
      </div>
    </div>
  );
};
