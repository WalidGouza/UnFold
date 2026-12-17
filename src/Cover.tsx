import cover0 from "./covers/0.png";
import cover1 from "./covers/1.png";
import cover2 from "./covers/2.png";
import cover3 from "./covers/3.png";
import cover4 from "./covers/4.png";
import cover5 from "./covers/5.png";
import hero0 from "./covers/hero-0.png";

const covers = [cover0, cover1, cover2, cover3, cover4, cover5];
export const coverCount = covers.length;

/** Decorative. The first cover has a larger version for the hero. */
export function Cover({ index, hero = false }: { index: number; hero?: boolean }) {
  return <img className="art" src={hero && index === 0 ? hero0 : covers[index]} alt="" draggable={false} />;
}

export function CoverField({ value, onChange }: { value: number; onChange: (cover: number) => void }) {
  return (
    <div className="covers" role="group" aria-label="Cover">
      {covers.map((_, index) => (
        <button
          key={index}
          type="button"
          aria-label={`Cover ${index + 1}`}
          title={`Cover ${index + 1}`}
          aria-pressed={index === value}
          onClick={() => onChange(index)}
        >
          <Cover index={index} />
        </button>
      ))}
    </div>
  );
}
