import type { ReactNode } from "react";
import type { Project } from "./api";
import { Landscape } from "./Cover";
import { StatusBadge, Time } from "./ui";

type Props = { project: Project; eyebrow: string; title: ReactNode; children: ReactNode };

/** The banner of the library's latest project and of the workspace. */
export function Hero({ project, eyebrow, title, children }: Props) {
  return (
    <section className="hero" aria-label={project.name}>
      <Landscape cover={project.cover} />
      <small>
        {eyebrow} · <Time at={project.lastActivityAt} relative />
      </small>
      <div className="flex">
        {title}
        <StatusBadge status={project.status} />
      </div>
      <p>{project.nextStep ? `Next step · ${project.nextStep}` : project.progress || "No checkpoint yet"}</p>
      <div className="flex">{children}</div>
    </section>
  );
}
