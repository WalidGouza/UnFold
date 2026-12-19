import { BookOpen, ChartColumn, Database, Leaf, PanelsTopLeft, PenTool } from "lucide-react";

const landscapes = ["Peaks", "Forest", "Dunes", "Ocean", "City", "Lake"];
export const coverCount = landscapes.length;

/** Where the sun and moon sit in each landscape: left %, top %, size px. */
const orbits = [
  [81, 30, 68],
  [69, 26, 43],
  [86, 33, 60],
  [77, 30, 58],
  [88, 22, 40],
  [78, 31, 60],
];

/** Decorative. The time of day comes from `data-phase` on the page. */
export function Landscape({ cover }: { cover: number }) {
  const path = `/scenes/${cover}-`;
  const [left, top, size] = orbits[cover];
  return (
    <span aria-hidden className={`scene scene${cover}`}>
      <img alt="" src={`${path}sky.svg`} className="night" draggable={false} />
      <span className="orbit" style={{ left: `${left}%`, top: `${top}%`, width: size }}>
        <span className="sun" />
        <svg className="moon" viewBox="-36 -36 72 72">
          {[0, 1, 4].includes(cover) ? <path d="M-7 -34 A35 35 0 1 0 34 7 A31 31 0 0 1 -7 -34Z" /> : <circle r="32" />}
        </svg>
      </span>
      <img alt="" src={`${path}day.svg`} className="terrain" draggable={false} />
      <img alt="" src={`${path}night.svg`} className="night" draggable={false} />
    </span>
  );
}

const badges = [PanelsTopLeft, Leaf, PenTool, ChartColumn, Database, BookOpen];

/** A folder in the cover's color, shown on cards. */
export function FolderBadge({ cover }: { cover: number }) {
  const Icon = badges[cover];
  return (
    <span className={`badge scene${cover}`} aria-hidden>
      <span>
        <Icon />
      </span>
    </span>
  );
}

export function CoverField({ value, onChange }: { value: number; onChange: (cover: number) => void }) {
  return (
    <div className="covers" role="group" aria-label="Cover">
      {landscapes.map((name, index) => (
        <button
          key={name}
          type="button"
          aria-label={name}
          title={name}
          aria-pressed={index === value}
          onClick={() => onChange(index)}
        >
          <Landscape cover={index} />
        </button>
      ))}
    </div>
  );
}
