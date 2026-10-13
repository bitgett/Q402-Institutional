"use client";

import { useState } from "react";
import {
  ModalShell,
  Field,
  PrimaryCTA,
  GhostButton,
  inputStyle,
  MODAL_TEXT,
  MODAL_MUTED,
} from "../../components/modal-kit";
import { fs } from "../theme";

interface Props {
  /** Called when user confirms; receives trimmed label (empty string = no label). */
  onCreate: (label: string) => void;
  onClose: () => void;
  /** True while a create API call is in-flight — disables inputs and shows busy. */
  creating: boolean;
}

export function NewWalletConfirmModal({ onCreate, onClose, creating }: Props) {
  const [label, setLabel] = useState("");

  return (
    <ModalShell
      title="New Agent Wallet"
      onClose={onClose}
      closeDisabled={creating}
      footer={
        <div style={{ display: "flex", gap: 8 }}>
          <GhostButton onClick={onClose} disabled={creating}>
            Cancel
          </GhostButton>
          <div style={{ flex: 1 }}>
            <PrimaryCTA onClick={() => onCreate(label.trim())} busy={creating}>
              Create wallet
            </PrimaryCTA>
          </div>
        </div>
      }
    >
      <Field label="Wallet name" hint="optional · max 40 chars" htmlFor="new-wallet-label">
        <input
          id="new-wallet-label"
          type="text"
          placeholder="e.g. Trading Bot"
          maxLength={40}
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          disabled={creating}
          style={inputStyle()}
          autoFocus
        />
      </Field>

      <div style={{ borderRadius: 10, padding: "11px 13px", background: "rgba(255,255,255,.03)", border: "1px solid rgba(255,255,255,.07)" }}>
        <strong style={{ display: "block", fontSize: fs.body, color: MODAL_TEXT, marginBottom: 5 }}>
          Mode C · Managed
        </strong>
        <span style={{ display: "block", fontSize: fs.label, color: MODAL_MUTED, lineHeight: 1.5 }}>
          Q402 signs for this dedicated wallet. Your personal wallet stays separate.
        </span>
      </div>
    </ModalShell>
  );
}
