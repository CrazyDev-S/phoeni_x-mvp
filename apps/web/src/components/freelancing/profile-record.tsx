"use client";

import { Plus, Trash2 } from "lucide-react";
import type { ReactNode } from "react";

import { Panel, PanelHead } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { Chip, ChipRow } from "@/components/ui/chip";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { EducationEntry, WorkEntry } from "@/lib/freelancing";

const EMPLOYMENT_TYPES = ["Full-time", "Contract", "Freelance"] as const;

const BLANK_ROLE: WorkEntry = { company: "", role: "", location: "", duration: "", employment_type: "", description: "" };
const BLANK_SCHOOL: EducationEntry = { school: "", degree: "", field: "", duration: "" };

/** Upwork's employment history: the roles the writer turns into case studies. */
export function EmploymentPanel({
  value,
  onChange,
  className,
}: {
  value: WorkEntry[];
  onChange: (value: WorkEntry[]) => void;
  className?: string;
}) {
  const list = entries(value, onChange);
  return (
    <EntryPanel title="Employment history" count={value.length} className={className} onAdd={() => list.add(BLANK_ROLE)}>
      {value.map((role, index) => (
        <Entry key={index} label="role" onRemove={() => list.remove(index)}>
          <Input
            aria-label="Role"
            placeholder="Role, e.g. Lead Flutter engineer"
            autoFocus={isNew(value, index, !role.role && !role.company)}
            value={role.role}
            onChange={(e) => list.edit(index, { role: e.target.value })}
          />
          <Input aria-label="Company" placeholder="Company" value={role.company} onChange={(e) => list.edit(index, { company: e.target.value })} />
          <Input aria-label="Location" placeholder="City, Country or Remote" value={role.location} onChange={(e) => list.edit(index, { location: e.target.value })} />
          <Input aria-label="Dates" placeholder="Jan 2021 – Present" value={role.duration} onChange={(e) => list.edit(index, { duration: e.target.value })} />
          <ChipRow className="sm:col-span-2" role="group" aria-label="Employment type">
            {EMPLOYMENT_TYPES.map((type) => {
              const active = role.employment_type === type;
              return (
                <Chip
                  key={type}
                  type="button"
                  size="sm"
                  active={active}
                  className="active:scale-95"
                  onClick={() => list.edit(index, { employment_type: active ? "" : type })}
                >
                  {type}
                </Chip>
              );
            })}
          </ChipRow>
          <Textarea
            aria-label="What you did there"
            rows={3}
            placeholder="What you built, the hardest problem, the outcome"
            className="min-h-16 resize-y sm:col-span-2"
            value={role.description}
            onChange={(e) => list.edit(index, { description: e.target.value })}
          />
        </Entry>
      ))}
    </EntryPanel>
  );
}

/** Upwork's education section. */
export function EducationPanel({
  value,
  onChange,
  className,
}: {
  value: EducationEntry[];
  onChange: (value: EducationEntry[]) => void;
  className?: string;
}) {
  const list = entries(value, onChange);
  return (
    <EntryPanel title="Education" count={value.length} className={className} onAdd={() => list.add(BLANK_SCHOOL)}>
      {value.map((school, index) => (
        <Entry key={index} label="school" onRemove={() => list.remove(index)}>
          <Input
            aria-label="School"
            placeholder="School"
            autoFocus={isNew(value, index, !school.school)}
            value={school.school}
            onChange={(e) => list.edit(index, { school: e.target.value })}
          />
          <Input aria-label="Years attended" placeholder="2012 – 2016" value={school.duration} onChange={(e) => list.edit(index, { duration: e.target.value })} />
          <Input aria-label="Degree" placeholder="Degree, e.g. Bachelor of Science" value={school.degree} onChange={(e) => list.edit(index, { degree: e.target.value })} />
          <Input aria-label="Field of study" placeholder="Field of study" value={school.field} onChange={(e) => list.edit(index, { field: e.target.value })} />
        </Entry>
      ))}
    </EntryPanel>
  );
}

function EntryPanel({
  title,
  count,
  className,
  onAdd,
  children,
}: {
  title: string;
  count: number;
  className?: string;
  onAdd: () => void;
  children: ReactNode;
}) {
  return (
    <Panel className={className}>
      <PanelHead title={title} count={count}>
        <Button type="button" size="xs" variant="outline" onClick={onAdd}>
          <Plus />
          Add
        </Button>
      </PanelHead>
      {count > 0 && <div className="space-y-1.5 p-2">{children}</div>}
    </Panel>
  );
}

/** One entry: its fields two to a row, and a remove button beside them. */
function Entry({ label, onRemove, children }: { label: string; onRemove: () => void; children: ReactNode }) {
  return (
    <div className="bg-muted/50 grid grid-cols-[minmax(0,1fr)_2rem] items-start gap-1.5 rounded-md p-2">
      <div className="grid gap-1.5 sm:grid-cols-2">{children}</div>
      <Button type="button" size="icon" variant="ghost" className="text-muted-foreground" aria-label={`Remove ${label}`} onClick={onRemove}>
        <Trash2 />
      </Button>
    </div>
  );
}

/** The blank entry just added at the end takes the focus; entries loaded with the form do not. */
function isNew(list: unknown[], index: number, blank: boolean): boolean {
  return blank && index === list.length - 1;
}

function entries<T>(value: T[], onChange: (value: T[]) => void) {
  return {
    add: (blank: T) => onChange([...value, { ...blank }]),
    remove: (index: number) => onChange(value.filter((_, i) => i !== index)),
    edit: (index: number, patch: Partial<T>) => onChange(value.map((item, i) => (i === index ? { ...item, ...patch } : item))),
  };
}
