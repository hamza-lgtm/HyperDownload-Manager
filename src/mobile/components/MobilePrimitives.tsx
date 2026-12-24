import React from "react";
import { Loader2, X } from "lucide-react";

export type MobileBadgeVariant =
  | "default"
  | "sky"
  | "emerald"
  | "amber"
  | "rose"
  | "purple";

export const MobileCard: React.FC<{
  children: React.ReactNode;
  className?: string;
}> = ({ children, className = "" }) => (
  <div
    className={`bg-[#0d1526] rounded-2xl border border-[#1e293b] p-4 ${className}`}
  >
    {children}
  </div>
);

export const MobileSectionHeader: React.FC<{
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
}> = ({ title, subtitle, right }) => (
  <div className="flex items-center justify-between gap-2 mb-1">
    <div className="min-w-0 flex-1">
      <h3 className="text-[15px] font-bold text-[#f1f5f9] leading-tight">{title}</h3>
      {subtitle ? (
        <p className="text-[12px] text-[#94a3b8] mt-0.5 leading-snug">{subtitle}</p>
      ) : null}
    </div>
    {right}
  </div>
);

export const MobileBadge: React.FC<{
  label: string;
  variant?: MobileBadgeVariant;
  icon?: React.ReactNode;
}> = ({ label, variant = "default", icon }) => {
  const styles: Record<MobileBadgeVariant, string> = {
    default: "bg-[#1e293b] border-[#334155] text-[#94a3b8]",
    sky: "bg-[#0ea5e9]/15 border-[#0ea5e9]/35 text-[#38bdf8]",
    emerald: "bg-[#10b981]/15 border-[#10b981]/35 text-[#34d399]",
    amber: "bg-[#f59e0b]/15 border-[#f59e0b]/35 text-[#fbbf24]",
    rose: "bg-[#f43f5e]/15 border-[#f43f5e]/35 text-[#fb7185]",
    purple: "bg-[#a855f7]/15 border-[#a855f7]/35 text-[#c084fc]",
  };

  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-[3px] rounded-full border text-[10px] font-semibold whitespace-nowrap shrink-0 ${styles[variant]}`}
    >
      {icon}
      <span>{label}</span>
    </span>
  );
};

export type MobileButtonVariant =
  | "primary"
  | "secondary"
  | "outline"
  | "ghost"
  | "danger"
  | "success";

export const MobileButton: React.FC<{
  label?: string;
  icon?: React.ReactNode;
  variant?: MobileButtonVariant;
  size?: "sm" | "md" | "lg";
  loading?: boolean;
  disabled?: boolean;
  className?: string;
  type?: "button" | "submit";
  onPress: () => void;
}> = ({
  label,
  icon,
  variant = "primary",
  size = "md",
  loading = false,
  disabled = false,
  className = "",
  type = "button",
  onPress,
}) => {
  const variants: Record<MobileButtonVariant, string> = {
    primary: "bg-[#0ea5e9] border-[#0ea5e9] text-[#020617] hover:bg-[#38bdf8]",
    secondary: "bg-[#1e293b] border-[#334155] text-[#f1f5f9] hover:bg-[#334155]/80",
    outline: "bg-transparent border-[#334155] text-[#f1f5f9] hover:bg-[#1e293b]/50",
    ghost: "bg-transparent border-transparent text-[#94a3b8] hover:bg-[#1e293b]/50",
    danger: "bg-[#f43f5e]/15 border-[#f43f5e]/35 text-[#fb7185] hover:bg-[#f43f5e]/25",
    success: "bg-[#10b981]/15 border-[#10b981]/35 text-[#34d399] hover:bg-[#10b981]/25",
  };

  const sizes = {
    sm: "py-[7px] px-2.5 rounded-lg text-[12px]",
    md: "py-2.5 px-3.5 rounded-[10px] text-[13px]",
    lg: "py-3.5 px-[18px] rounded-xl text-[15px]",
  };

  return (
    <button
      type={type}
      disabled={disabled || loading}
      onClick={onPress}
      className={`inline-flex items-center justify-center gap-1.5 border font-semibold transition-all active:scale-[0.98] disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer ${variants[variant]} ${sizes[size]} ${className}`}
    >
      {loading ? (
        <Loader2 className="w-4 h-4 animate-spin" />
      ) : (
        <>
          {icon}
          {label ? <span>{label}</span> : null}
        </>
      )}
    </button>
  );
};

export const MobileInput: React.FC<
  React.InputHTMLAttributes<HTMLInputElement> & {
    label?: string;
    helperText?: string;
    error?: string;
  }
> = ({ label, helperText, error, className = "", ...props }) => (
  <div className="flex flex-col gap-1.5">
    {label ? (
      <label className="text-[12px] font-semibold text-[#94a3b8]">{label}</label>
    ) : null}
    <input
      className={`w-full bg-[#0b1220] border rounded-[10px] px-3 py-2.5 text-[14px] text-[#f1f5f9] placeholder:text-[#64748b] focus:outline-none focus:border-[#0ea5e9] transition-colors ${
        error ? "border-[#f43f5e]" : "border-[#334155]"
      } ${className}`}
      {...props}
    />
    {error ? (
      <span className="text-[11px] text-[#fb7185]">{error}</span>
    ) : helperText ? (
      <span className="text-[11px] text-[#64748b] leading-snug">{helperText}</span>
    ) : null}
  </div>
);

export const MobileProgressBar: React.FC<{
  percent: number;
  colorClass?: string;
  height?: number;
}> = ({ percent, colorClass = "bg-[#0ea5e9]", height = 6 }) => {
  const clamped = Math.min(100, Math.max(0, Number.isFinite(percent) ? percent : 0));
  return (
    <div
      className="w-full rounded-full bg-[#1e293b] overflow-hidden"
      style={{ height }}
    >
      <div
        className={`h-full rounded-full transition-all duration-300 ${colorClass}`}
        style={{ width: `${clamped}%` }}
      />
    </div>
  );
};

export const MobileEmptyState: React.FC<{
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
}> = ({ icon, title, subtitle }) => (
  <div className="flex flex-col items-center justify-center py-10 px-6 border border-dashed border-[#1e293b] rounded-2xl gap-2 text-center">
    {icon}
    <p className="text-[14px] font-semibold text-[#f1f5f9]">{title}</p>
    {subtitle ? (
      <p className="text-[12px] text-[#64748b] leading-relaxed">{subtitle}</p>
    ) : null}
  </div>
);

export const MobileSwitchRow: React.FC<{
  label: string;
  description?: string;
  value: boolean;
  onValueChange: (val: boolean) => void;
  disabled?: boolean;
}> = ({ label, description, value, onValueChange, disabled }) => (
  <div className="flex items-center justify-between gap-3 py-1.5">
    <div className="min-w-0 flex-1">
      <div className="text-[13px] font-medium text-[#f1f5f9] leading-snug">{label}</div>
      {description ? (
        <div className="text-[11px] text-[#94a3b8] mt-0.5 leading-snug">
          {description}
        </div>
      ) : null}
    </div>
    <button
      type="button"
      role="switch"
      aria-checked={value}
      disabled={disabled}
      onClick={() => onValueChange(!value)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors cursor-pointer disabled:opacity-50 ${
        value ? "bg-[#0ea5e9]" : "bg-[#1e293b]"
      }`}
    >
      <span
        className={`inline-block h-5 w-5 rounded-full bg-white shadow transition-transform ${
          value ? "translate-x-[22px]" : "translate-x-[2px]"
        }`}
      />
    </button>
  </div>
);

export const MobileBottomSheet: React.FC<{
  visible: boolean;
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
}> = ({ visible, title, subtitle, onClose, children }) => {
  if (!visible) return null;

  return (
    <div className="absolute inset-0 z-50 flex flex-col justify-end bg-black/70 animate-fade-in">
      <div className="absolute inset-0" onClick={onClose} />
      <div className="relative bg-[#0f172a] rounded-t-[24px] border-t border-[#1e293b] max-h-[88%] flex flex-col shadow-2xl">
        <div className="w-10 h-1 rounded-full bg-[#334155] mx-auto mt-2.5 shrink-0" />
        <div className="flex items-center justify-between gap-2 px-5 py-3 border-b border-[#1e293b] shrink-0">
          <div className="min-w-0 flex-1">
            <h3 className="text-[16px] font-bold text-[#f1f5f9]">{title}</h3>
            {subtitle ? (
              <p className="text-[12px] text-[#94a3b8] mt-0.5">{subtitle}</p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-[10px] bg-[#1e293b] text-[#94a3b8] hover:text-white cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="overflow-y-auto p-5 flex flex-col gap-3">{children}</div>
      </div>
    </div>
  );
};

export const MobileConfirmDialog: React.FC<{
  open: boolean;
  title: string;
  message: string;
  actions: {
    label: string;
    variant?: MobileButtonVariant;
    onPress: () => void;
  }[];
  onClose: () => void;
}> = ({ open, title, message, actions, onClose }) => {
  if (!open) return null;
  return (
    <div className="absolute inset-0 z-[70] flex items-center justify-center p-5 bg-black/75">
      <div className="absolute inset-0" onClick={onClose} />
      <div className="relative w-full max-w-[320px] rounded-2xl bg-[#0f172a] border border-[#1e293b] p-5 shadow-2xl flex flex-col gap-3">
        <h4 className="text-[15px] font-bold text-[#f1f5f9]">{title}</h4>
        <p className="text-[12px] text-[#94a3b8] leading-relaxed">{message}</p>
        <div className="flex flex-col gap-2 pt-1">
          {actions.map((act) => (
            <MobileButton
              key={act.label}
              variant={act.variant || "secondary"}
              size="md"
              label={act.label}
              onPress={() => {
                onClose();
                act.onPress();
              }}
            />
          ))}
        </div>
      </div>
    </div>
  );
};
