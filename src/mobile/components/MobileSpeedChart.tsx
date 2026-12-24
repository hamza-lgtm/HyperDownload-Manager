import React from "react";
import { Cpu, Magnet, Zap } from "lucide-react";
import { formatSpeed } from "@shared/utils/formatters";
import { MobileBadge, MobileCard } from "./MobilePrimitives";

interface MobileSpeedChartProps {
  speedHistory: number[];
  currentSpeed: number;
  ffmpegAvailable?: boolean;
  bittorrentAvailable?: boolean;
}

export const MobileSpeedChart: React.FC<MobileSpeedChartProps> = ({
  speedHistory,
  currentSpeed,
  ffmpegAvailable,
  bittorrentAvailable,
}) => {
  const maxVal = Math.max(...speedHistory, 1024 * 100);

  return (
    <MobileCard className="flex flex-col gap-2.5">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <Zap className="w-[15px] h-[15px] text-[#38bdf8]" />
            <span className="text-[14px] font-bold text-[#f1f5f9]">Live Bandwidth</span>
          </div>
          <p className="text-[11px] text-[#64748b] mt-0.5">
            30-second window • Peak {formatSpeed(maxVal)}
          </p>
        </div>
        <span className="text-[18px] font-bold text-[#38bdf8] tabular-nums shrink-0">
          {formatSpeed(currentSpeed)}
        </span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        <MobileBadge
          label={ffmpegAvailable ? "FFmpeg Ready" : "yt-dlp Direct"}
          variant={ffmpegAvailable ? "emerald" : "amber"}
          icon={
            <Cpu
              className={`w-2.5 h-2.5 ${
                ffmpegAvailable ? "text-[#34d399]" : "text-[#fbbf24]"
              }`}
            />
          }
        />
        {bittorrentAvailable ? (
          <MobileBadge
            label="BitTorrent Ready"
            variant="purple"
            icon={<Magnet className="w-2.5 h-2.5 text-[#c084fc]" />}
          />
        ) : null}
      </div>

      <div className="h-[108px] flex items-end gap-[3px] pt-2 border-t border-[#1e293b]/70">
        {speedHistory.map((spd, idx) => {
          const pct = Math.max(4, Math.min(100, (spd / maxVal) * 100));
          return (
            <div
              key={idx}
              className="flex-1 h-full flex items-end bg-[#0f172a]/70 rounded-t-[3px] overflow-hidden"
            >
              <div
                className="w-full bg-[#0ea5e9] rounded-t-[3px] transition-all duration-300"
                style={{ height: `${pct}%` }}
                title={formatSpeed(spd)}
              />
            </div>
          );
        })}
      </div>
    </MobileCard>
  );
};
