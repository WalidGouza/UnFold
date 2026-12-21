import { Download, LayoutGrid, Monitor, Moon, Sparkles, Sun, SunMoon, Terminal, Upload } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { type BackupSummary, type Settings, api } from "./api";
import { Landscape } from "./Cover";
import { FormDialog } from "./Dialog";

const themes = [
  { value: "system", label: "System", Icon: Monitor },
  { value: "light", label: "Light", Icon: Sun },
  { value: "dark", label: "Dark", Icon: Moon },
] as const;

const lightings = [
  { value: "theme", label: "Theme", hint: "Sunlight in light mode and moonlight in dark mode." },
  {
    value: "localTime",
    label: "Local time",
    hint: "Morning starts at 06:00, day at 10:00, evening at 17:00 and night at 20:00 on your clock.",
  },
  ...(["morning", "day", "evening", "night"] as const).map((value) => ({
    value,
    label: value[0].toUpperCase() + value.slice(1),
    hint: "This lighting stays the same when the app theme changes.",
  })),
];

const terminals = [
  { value: "windowsTerminal", label: "Windows Terminal" },
  { value: "powerShell", label: "PowerShell" },
  { value: "commandPrompt", label: "Command Prompt" },
] as const;

type Props = {
  settings: Settings;
  /** Saves one preference at once. */
  onChange: (settings: Settings) => void;
  /** Runs an action and shows its failure with a Retry button. */
  run: (action: () => Promise<void>) => void;
  notify: (text: string) => void;
  onRestored: () => void;
};

export function SettingsPage({ settings, onChange, run, notify, onRestored }: Props) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [restoring, setRestoring] = useState<{ file: string; summary: BackupSummary } | null>(null);
  const change = (part: Partial<Settings>) => onChange({ ...settings, ...part });

  useEffect(() => heading.current!.focus({ preventScroll: true }), []);

  const exportBackup = () =>
    run(async () => {
      if (await api.exportBackup()) notify("Backup saved");
    });

  // The backup is checked completely before anything is replaced.
  const chooseBackup = () =>
    run(async () => {
      const file = await api.pickBackup();
      if (file) setRestoring({ file, summary: await api.previewBackup(file) });
    });

  return (
    <div className="enter settings">
      <h1 ref={heading} tabIndex={-1}>
        Settings
      </h1>

      <section aria-labelledby="appearance">
        <h2 id="appearance">Appearance</h2>
        <p>Choose how UnFold looks on this computer.</p>
        <div className="preview">
          <Landscape cover={0} />
        </div>
        <div className="choices" role="radiogroup" aria-label="Theme">
          {themes.map(({ value, label, Icon }) => (
            <label key={value}>
              <input
                type="radio"
                name="theme"
                className="sr-only"
                checked={settings.theme === value}
                onChange={() => change({ theme: value })}
              />
              <Icon aria-hidden />
              {label}
            </label>
          ))}
        </div>
        <label className="setting">
          <SunMoon aria-hidden />
          <span>
            <b>Banner lighting</b>
            <small>{lightings.find(({ value }) => value === settings.lighting)!.hint}</small>
          </span>
          <select
            value={settings.lighting}
            onChange={(e) => change({ lighting: e.target.value as Settings["lighting"] })}
          >
            {lightings.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="setting">
          <Sparkles aria-hidden />
          <span>
            <b>Reduce motion</b>
            <small>Turn off animations and transitions. UnFold also follows the Windows setting.</small>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={settings.reduceMotion}
            onChange={(e) => change({ reduceMotion: e.target.checked })}
          />
        </label>
      </section>

      <section aria-labelledby="workspace">
        <h2 id="workspace">Workspace</h2>
        <label className="setting">
          <Terminal aria-hidden />
          <span>
            <b>Default terminal</b>
            <small>Opens at the project folder, from the Terminal button and from launch profiles.</small>
          </span>
          <select
            value={settings.terminal}
            onChange={(e) => change({ terminal: e.target.value as Settings["terminal"] })}
          >
            {terminals.map(({ value, label }) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="setting">
          <LayoutGrid aria-hidden />
          <span>
            <b>Default view</b>
            <small>How the library shows your projects.</small>
          </span>
          <select value={settings.layout} onChange={(e) => change({ layout: e.target.value as Settings["layout"] })}>
            <option value="grid">Grid</option>
            <option value="list">List</option>
          </select>
        </label>
      </section>

      <section aria-labelledby="ai">
        <h2 id="ai">Local AI</h2>
        <label className="setting">
          <Sparkles aria-hidden />
          <span>
            <b>Catch me up</b>
            <small>
              Show Catch me up in the Library and workspace. Generate a briefing from selected notes and optional Git history using Ollama on this computer. UnFold remembers the mode, not the generated text.
            </small>
          </span>
          <input
            type="checkbox"
            role="switch"
            className="switch"
            checked={settings.aiRecap}
            onChange={(e) => change({ aiRecap: e.target.checked })}
          />
        </label>
        {settings.aiRecap && (
          <label className="setting">
            <Sparkles aria-hidden />
            <span>
              <b>Model</b>
              <small>One you already downloaded, for example with: ollama pull qwen3:4b</small>
            </span>
            <input value={settings.aiModel} onChange={(e) => change({ aiModel: e.target.value })} />
          </label>
        )}
      </section>

      <section aria-labelledby="backup">
        <h2 id="backup">Backup and restore</h2>
        <p>
          A backup holds your projects, notes, decisions, folder paths, categories, resources, launch profiles,
          templates and settings. Your project files stay in their folders and aren’t included, and neither are command
          approvals, run records or file change tracking.
        </p>
        <div className="flex">
          <button onClick={exportBackup}>
            <Upload />
            Export backup
          </button>
          <button onClick={chooseBackup}>
            <Download />
            Restore backup
          </button>
        </div>
      </section>

      {restoring && (
        <FormDialog
          title="Restore this backup?"
          dirty={false}
          danger
          submitLabel="Replace my data"
          onSave={() => api.restoreBackup(restoring.file).then(() => {})}
          onSaved={() => {
            setRestoring(null);
            onRestored();
          }}
          onClose={() => setRestoring(null)}
        >
          <p>{restoring.file}</p>
          <ul>
            <li>{count(restoring.summary.projects, "project")}</li>
            <li>{count(restoring.summary.checkpoints, "checkpoint")}</li>
            <li>{count(restoring.summary.resources, "resource")}</li>
            <li>{count(restoring.summary.profiles, "launch profile")}</li>
            <li>{count(restoring.summary.templates, "template")}</li>
          </ul>
          <p>
            Everything in UnFold now is replaced. A copy of it is kept next to UnFold’s data, so nothing is lost.
            Nothing opens now: each restored launch profile is shown for review before it first runs, and commands need
            your approval again. File change tracking stays off until you turn it on again.
          </p>
        </FormDialog>
      )}
    </div>
  );
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
