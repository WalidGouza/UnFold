import { useId } from "react";

// Folded-paper covers drawn as gradient facets: [path, light edge, dark edge].
type Facet = [path: string, from: string, to: string];
type Art = { background: string; facets: Facet[] };

const covers: Art[] = [
  {
    background: "#12123a",
    facets: [
      ["M0 85 62 58 130 72 80 100H0Z", "#3a37a0", "#1c1b5c"],
      ["M62 58 160 25 235 42 110 100Z", "#4a48d8", "#2a2894"],
      ["M80 100 160 25 226 72 180 100Z", "#6f6df6", "#403dd0"],
      ["M160 25 270 35 226 72Z", "#3432b4", "#211f7c"],
      ["M226 72 290 0H350L318 48Z", "#9a9bff", "#5c5af0"],
      ["M318 48 350 0H400V40L272 86 226 72Z", "#4340d2", "#2422a0"],
      ["M180 100 226 72 272 86 400 40V100Z", "#4d4be6", "#2b28b0"],
    ],
  },
  {
    background: "#2c8a66",
    facets: [
      ["M0 60 155 5 400 70V100H0Z", "#0f6a48", "#0a4a33"],
      ["M0 0H155L0 55Z", "#63c79f", "#2f9a70"],
      ["M155 5 400 0V50L270 42Z", "#8fe6c2", "#4fb389"],
      ["M0 100 125 45 260 100Z", "#3fae82", "#14704d"],
      ["M125 45 330 78 400 100H260Z", "#8ce0bd", "#3c9f78"],
      ["M220 62 330 42 400 55V88Z", "#17805a", "#0b5239"],
    ],
  },
  {
    background: "#e58a52",
    facets: [
      ["M220 100 0 70V20Z", "#f8c4a2", "#e59a6c"],
      ["M220 100 0 20V0H60Z", "#d96a2c", "#b84c14"],
      ["M220 100 60 0H135Z", "#fbb98a", "#ea8848"],
      ["M220 100 135 0H200Z", "#e06c28", "#b9480d"],
      ["M220 100 200 0H265Z", "#ffc898", "#ee8c48"],
      ["M220 100 265 0H340Z", "#d9601e", "#a94109"],
      ["M220 100 340 0H400V35Z", "#ffc08c", "#ec8a4a"],
      ["M220 100 400 35V100Z", "#dd7434", "#b7500f"],
    ],
  },
  {
    background: "#78b2ee",
    facets: [
      ["M0 10C90 0 130 70 230 55S340 0 400 20V100H0Z", "#4f93df", "#2a66b8"],
      ["M0 45C80 20 140 90 240 75S350 25 400 45V100H0Z", "#1f5cad", "#0e3a7c"],
      ["M0 75C60 45 120 65 190 88S330 90 400 65V100H0Z", "#8cc2f7", "#3f83d0"],
      ["M0 92C50 70 90 78 150 100H0Z", "#2b6abb", "#164a91"],
    ],
  },
  {
    background: "#8e4658",
    facets: [
      ["M0 0H125V30L0 70Z", "#f0a0ae", "#cf7385"],
      ["M0 70 100 28V100H0Z", "#a95567", "#7c3647"],
      ["M100 0H125V100H100Z", "#f3adb9", "#d67f90"],
      ["M125 0H210L290 45 230 78V100H125Z", "#8a4153", "#662b3b"],
      ["M210 0H400L290 45Z", "#eb93a3", "#c46779"],
      ["M230 72 400 15V100H230Z", "#f2a5b3", "#c96c7f"],
    ],
  },
  {
    background: "#ead9c2",
    facets: [
      ["M0 35C60 10 110 25 170 60S320 60 400 25V100H0Z", "#dcc6a8", "#bb9f7a"],
      ["M140 45 225 8 290 35 400 70V100H180Z", "#c9ae89", "#a78a63"],
      ["M225 8 290 35 330 100 250 70Z", "#f3e5d0", "#d6bd9a"],
      ["M0 70C70 35 150 70 210 100H0Z", "#f1e2cc", "#cfb591"],
      ["M170 100C250 70 320 95 400 72V100Z", "#eedcc3", "#c8ad88"],
    ],
  },
];

/** Decorative. `index` is usually a project ID, so a project keeps its cover. */
export function Cover({ index }: { index: number }) {
  const id = useId();
  const { background, facets } = covers[(index - 1) % covers.length];
  return (
    <svg className="cover" viewBox="0 0 400 100" preserveAspectRatio="xMidYMid slice" aria-hidden>
      <rect width="400" height="100" fill={background} />
      {facets.map(([path, from, to], i) => (
        <g key={path}>
          <linearGradient id={`${id}${i}`} x1="0" y1="0" x2="0.6" y2="1">
            <stop stopColor={from} />
            <stop offset="1" stopColor={to} />
          </linearGradient>
          <path d={path} fill={`url(#${id}${i})`} stroke={from} strokeWidth="0.4" />
        </g>
      ))}
    </svg>
  );
}
