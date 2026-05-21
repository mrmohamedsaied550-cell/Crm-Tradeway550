'use client';

import { useEffect, useMemo, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertTriangle, Plus, Trash2 } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/input';
import { Modal } from '@/components/ui/modal';
import { Notice } from '@/components/ui/notice';
import { ApiError, pipelinesApi } from '@/lib/api';
import type { PipelineStageRow, PipelineStageStatus } from '@/lib/api-types';

/**
 * Sprint 22 — admin editor for the per-stage configuration that
 * Sprint 21's schema additions introduced (allowedStatuses,
 * requireStatusOnExit, isCaptainStart, ownerKind).
 *
 * Three sections inside the modal:
 *
 *   1. Status catalogue — a list of `{ code, label, labelAr }` rows
 *      with add / edit / delete. Status codes follow the same
 *      snake_case rule the API enforces. The "Captain trigger" knob
 *      (`convertToCaptain`) is set-able per row, but Sprint 22 only
 *      persists the JSONB shape; the consumer wires in Sprint 23+.
 *
 *   2. Stage policy — `requireStatusOnExit` toggle.
 *
 *   3. Handoff & ownership — `isCaptainStart` toggle + explicit
 *      `ownerKind` override (Lead / Operations / use convention).
 *
 * Save calls `pipelinesApi.updateStage(pipelineId, stageId, { ... })`
 * with the full set of changed fields. The server enforces the
 * partial-unique constraint on `isCaptainStart` and the in-use guard
 * on status code removal; errors surface in the modal.
 */

export interface StageSettingsModalProps {
  open: boolean;
  onClose: () => void;
  /** The pipeline this stage belongs to. */
  pipelineId: string;
  /** The stage being configured. Re-load on success drives a refresh. */
  stage: PipelineStageRow | null;
  /** Called with the updated row after a successful save. */
  onSaved: (updated: PipelineStageRow) => void;
}

interface DraftStatus {
  code: string;
  label: string;
  labelAr: string;
  convertToCaptain: boolean;
}

const CODE_RE = /^[a-z][a-z0-9_]*$/u;

function toDraft(s: PipelineStageStatus): DraftStatus {
  return {
    code: s.code,
    label: s.label,
    labelAr: s.labelAr,
    convertToCaptain: s.convertToCaptain ?? false,
  };
}

function fromDraft(d: DraftStatus): PipelineStageStatus {
  return {
    code: d.code,
    label: d.label,
    labelAr: d.labelAr,
    ...(d.convertToCaptain && { convertToCaptain: true }),
  };
}

export function StageSettingsModal({
  open,
  onClose,
  pipelineId,
  stage,
  onSaved,
}: StageSettingsModalProps): JSX.Element {
  const t = useTranslations('admin.pipelineBuilder.stageSettings');
  const tCommon = useTranslations('admin.common');

  const [statuses, setStatuses] = useState<DraftStatus[]>([]);
  const [requireStatusOnExit, setRequireStatusOnExit] = useState<boolean>(false);
  const [isCaptainStart, setIsCaptainStart] = useState<boolean>(false);
  const [ownerKind, setOwnerKind] = useState<'' | 'lead' | 'operations'>('');

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Reset on (re)open from the incoming stage row.
  useEffect(() => {
    if (!open || !stage) return;
    setStatuses((stage.allowedStatuses ?? []).map(toDraft));
    setRequireStatusOnExit(stage.requireStatusOnExit ?? false);
    setIsCaptainStart(stage.isCaptainStart ?? false);
    setOwnerKind((stage.ownerKind as 'lead' | 'operations' | null) ?? '');
    setError(null);
  }, [open, stage]);

  const validation = useMemo(() => {
    if (statuses.length === 0) return null;
    const codeSet = new Set<string>();
    for (const [i, s] of statuses.entries()) {
      if (!s.code.trim()) return t('errors.codeRequired', { row: i + 1 });
      if (!CODE_RE.test(s.code)) return t('errors.codeFormat', { row: i + 1 });
      if (codeSet.has(s.code)) return t('errors.codeDuplicate', { code: s.code });
      codeSet.add(s.code);
      if (!s.label.trim()) return t('errors.labelRequired', { row: i + 1 });
      if (!s.labelAr.trim()) return t('errors.labelArRequired', { row: i + 1 });
    }
    return null;
  }, [statuses, t]);

  function addRow(): void {
    setStatuses((prev) => [...prev, { code: '', label: '', labelAr: '', convertToCaptain: false }]);
  }

  function updateRow(index: number, patch: Partial<DraftStatus>): void {
    setStatuses((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  }

  function removeRow(index: number): void {
    setStatuses((prev) => prev.filter((_, i) => i !== index));
  }

  async function onSave(): Promise<void> {
    if (!stage) return;
    if (validation) {
      setError(validation);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const updated = await pipelinesApi.updateStage(pipelineId, stage.id, {
        allowedStatuses: statuses.map(fromDraft),
        requireStatusOnExit,
        isCaptainStart,
        ownerKind: ownerKind === '' ? null : ownerKind,
      });
      onSaved(updated);
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  }

  if (!stage) return <></>;

  return (
    <Modal
      open={open}
      title={t('title', { stage: stage.name })}
      onClose={onClose}
      width="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={submitting}>
            {tCommon('cancel')}
          </Button>
          <Button onClick={() => void onSave()} loading={submitting} disabled={validation !== null}>
            {tCommon('save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-5">
        {error ? <Notice tone="error">{error}</Notice> : null}

        {/* ─── Section 1 — Status catalogue ─── */}
        <section className="flex flex-col gap-3">
          <header className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-ink-primary">{t('statuses.title')}</h3>
              <p className="text-xs text-ink-tertiary">{t('statuses.subtitle')}</p>
            </div>
            <Button variant="secondary" size="sm" onClick={addRow}>
              <Plus className="h-3.5 w-3.5" aria-hidden="true" />
              {t('statuses.add')}
            </Button>
          </header>
          {statuses.length === 0 ? (
            <Notice tone="info">{t('statuses.empty')}</Notice>
          ) : (
            <ul className="flex flex-col divide-y divide-surface-border rounded-lg border border-surface-border bg-surface-card">
              {statuses.map((s, i) => (
                <li key={i} className="grid grid-cols-12 items-start gap-3 px-3 py-3">
                  <div className="col-span-3">
                    <Field label={t('statuses.code')} hint={t('statuses.codeHint')}>
                      <Input
                        value={s.code}
                        onChange={(e) => updateRow(i, { code: e.target.value })}
                        maxLength={40}
                        spellCheck={false}
                        className="font-mono text-xs"
                      />
                    </Field>
                  </div>
                  <div className="col-span-3">
                    <Field label={t('statuses.labelEn')}>
                      <Input
                        value={s.label}
                        onChange={(e) => updateRow(i, { label: e.target.value })}
                        maxLength={120}
                      />
                    </Field>
                  </div>
                  <div className="col-span-3">
                    <Field label={t('statuses.labelAr')}>
                      <Input
                        value={s.labelAr}
                        onChange={(e) => updateRow(i, { labelAr: e.target.value })}
                        maxLength={120}
                        dir="rtl"
                      />
                    </Field>
                  </div>
                  <div className="col-span-2 flex flex-col gap-1">
                    <label className="flex items-center gap-2 text-xs text-ink-secondary">
                      <input
                        type="checkbox"
                        checked={s.convertToCaptain}
                        onChange={(e) => updateRow(i, { convertToCaptain: e.target.checked })}
                      />
                      {t('statuses.convertToCaptain')}
                    </label>
                    <span className="text-[10px] text-ink-tertiary">
                      {t('statuses.convertToCaptainHint')}
                    </span>
                  </div>
                  <div className="col-span-1 flex justify-end pt-6">
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => removeRow(i)}
                      title={t('statuses.remove')}
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <p className="flex items-start gap-2 text-[11px] text-ink-tertiary">
            <AlertTriangle className="mt-0.5 h-3 w-3 flex-shrink-0" aria-hidden="true" />
            {t('statuses.inUseHint')}
          </p>
        </section>

        {/* ─── Section 2 — Stage policy ─── */}
        <section className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold text-ink-primary">{t('policy.title')}</h3>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={requireStatusOnExit}
              onChange={(e) => setRequireStatusOnExit(e.target.checked)}
              className="mt-1"
            />
            <span className="flex flex-col">
              <span className="font-medium text-ink-primary">{t('policy.requireOnExit')}</span>
              <span className="text-xs text-ink-tertiary">{t('policy.requireOnExitHint')}</span>
            </span>
          </label>
        </section>

        {/* ─── Section 3 — Handoff & ownership ─── */}
        <section className="flex flex-col gap-3">
          <h3 className="text-sm font-semibold text-ink-primary">{t('handoff.title')}</h3>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              checked={isCaptainStart}
              onChange={(e) => setIsCaptainStart(e.target.checked)}
              className="mt-1"
            />
            <span className="flex flex-col">
              <span className="font-medium text-ink-primary">{t('handoff.isCaptainStart')}</span>
              <span className="text-xs text-ink-tertiary">{t('handoff.isCaptainStartHint')}</span>
            </span>
          </label>
          <Field label={t('handoff.ownerKind')} hint={t('handoff.ownerKindHint')}>
            <Select
              value={ownerKind}
              onChange={(e) => setOwnerKind(e.target.value as '' | 'lead' | 'operations')}
            >
              <option value="">{t('handoff.ownerKindConvention')}</option>
              <option value="lead">{t('handoff.ownerKindLead')}</option>
              <option value="operations">{t('handoff.ownerKindOperations')}</option>
            </Select>
          </Field>
        </section>
      </div>
    </Modal>
  );
}
