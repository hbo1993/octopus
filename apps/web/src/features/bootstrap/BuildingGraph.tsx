import type { CSSProperties } from "react"

import { OctopusAiIcon } from "@/features/ai/OctopusAiIcon"

// A small graph that keeps assembling itself around the Octopus AI mark while Claude reads the
// file. Purely decorative: progress is announced by the text next to it. Positions are fixed,
// so the picture is calm and the layout never shifts.
const NODES: [number, number, number][] = [
  [118, 52, 9], [70, 112, 7], [168, 140, 8], [214, 44, 6], [392, 40, 7],
  [452, 98, 9], [520, 48, 6], [486, 150, 7], [372, 146, 6], [262, 150, 5],
]
const EDGES: [number, number][] = [
  [0, 1], [0, 2], [0, 3], [2, 9], [4, 5], [5, 6], [5, 7], [7, 8], [4, 6], [8, 9],
]
const COLORS = ["#1685EA", "#4B47E7", "#9F43D0", "#2E6BEB", "#7445DD"]
const CENTER = { x: 300, y: 92 }

export function BuildingGraph() {
  return (
    <div className="building-graph relative h-44 overflow-hidden rounded-lg border bg-background" aria-hidden="true">
      <svg viewBox="0 0 600 184" preserveAspectRatio="xMidYMid meet" className="absolute inset-0 size-full">
        <defs>
          <linearGradient id="building-scan" x1="0" x2="1" y1="0" y2="0">
            <stop offset="0" stopColor="#4B47E7" stopOpacity="0" />
            <stop offset="0.5" stopColor="#4B47E7" stopOpacity="0.14" />
            <stop offset="1" stopColor="#4B47E7" stopOpacity="0" />
          </linearGradient>
        </defs>
        <rect className="building-scan" x="-120" y="0" width="120" height="184" fill="url(#building-scan)" />
        {NODES.map(([x, y], i) => (
          <line key={`spoke-${i}`} className="building-spoke" x1={CENTER.x} y1={CENTER.y} x2={x} y2={y}
            style={{ "--delay": `${i * 0.45}s` } as CSSProperties} />
        ))}
        {EDGES.map(([a, b], i) => {
          const [x1, y1] = NODES[a]
          const [x2, y2] = NODES[b]
          return (
            <line key={`edge-${i}`} className="building-edge" x1={x1} y1={y1} x2={x2} y2={y2} pathLength={1}
              style={{ "--delay": `${Math.max(a, b) * 0.45 + 0.35}s` } as CSSProperties} />
          )
        })}
        {NODES.map(([x, y, r], i) => (
          <circle key={`node-${i}`} className="building-node" cx={x} cy={y} r={r} fill={COLORS[i % COLORS.length]}
            style={{ "--delay": `${i * 0.45}s` } as CSSProperties} />
        ))}
      </svg>
      <div className="absolute top-1/2 left-1/2 grid -translate-x-1/2 -translate-y-1/2 place-items-center">
        <span className="building-pulse absolute size-14 rounded-full" />
        <OctopusAiIcon className="relative size-12" />
      </div>
    </div>
  )
}
