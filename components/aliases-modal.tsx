"use client";

import { Button } from "@heroui/react";
import {
  Check,
  CircleAlert,
  Cpu,
  Laptop,
  Plus,
  Router,
  Server,
  Smartphone,
  Tag,
  Trash2,
  Tv,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DeviceAlias } from "@/lib/model";
import { Modal } from "./confirm-dialog";

const GROUP_CHIPS = ["个人设备", "工作设备", "移动设备", "智能家居", "服务器", "IoT"];

const ICONS = [
  { id: "laptop", label: "电脑", icon: Laptop },
  { id: "smartphone", label: "手机", icon: Smartphone },
  { id: "tv", label: "影音", icon: Tv },
  { id: "server", label: "服务器", icon: Server },
  { id: "router", label: "网络", icon: Router },
  { id: "cpu", label: "IoT", icon: Cpu },
] as const;

function AliasIcon({ icon, size = 16 }: { icon: string; size?: number }) {
  const match = ICONS.find(item => item.id === icon);
  const Icon = match ? match.icon : Tag;
  return <Icon size={size} />;
}

function parseMembersText(text: string): string[] {
  return Array.from(
    new Set(
      text
        .split(/[\n,，]+/)
        .map(part => part.trim())
        .filter(Boolean),
    ),
  );
}

export function AliasesModal({
  open,
  initialMember,
  initialAliasId,
  instance,
  onClose,
  onSaved,
}: {
  open: boolean;
  initialMember?: string;
  initialAliasId?: string;
  instance: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [aliases, setAliases] = useState<DeviceAlias[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [savedMsg, setSavedMsg] = useState("");
  const [deleteConfirmId, setDeleteConfirmId] = useState<string | null>(null);

  const [editId, setEditId] = useState<string | undefined>(undefined);
  const [name, setName] = useState("");
  const [group, setGroup] = useState("");
  const [icon, setIcon] = useState("laptop");
  const [membersText, setMembersText] = useState("");

  const selectAlias = useCallback((alias: DeviceAlias) => {
    setEditId(alias.id);
    setName(alias.name);
    setGroup(alias.group);
    setIcon(alias.icon || "laptop");
    setMembersText(alias.members.join("\n"));
    setError("");
    setSavedMsg("");
  }, []);

  const resetForNew = useCallback((prefillMember?: string) => {
    setEditId(undefined);
    setName(prefillMember ? prefillMember : "");
    setGroup("");
    setIcon("laptop");
    setMembersText(prefillMember ? prefillMember : "");
    setError("");
    setSavedMsg("");
  }, []);

  const loadAliases = useCallback(async (applyInitial: boolean, signal?: AbortSignal) => {
    setLoading(true);
    setError("");
    try {
      const res = await fetch(`/api/aliases?instance=${encodeURIComponent(instance)}`, { signal });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error || "无法加载设备别名列表。");
      }
      const payload = (await res.json()) as { aliases?: DeviceAlias[] };
      if (signal?.aborted) return;
      const list = payload.aliases ?? [];
      setAliases(list);

      if (applyInitial) {
        const byId = initialAliasId ? list.find(item => item.id === initialAliasId) : undefined;
        const byMember =
          !byId && initialMember
            ? list.find(item => item.members.includes(initialMember))
            : undefined;
        const matched = byId || byMember;
        if (matched) {
          selectAlias(matched);
        } else {
          resetForNew(initialMember);
        }
      }
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error && err.message ? err.message : "加载设备别名失败。");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [instance, initialAliasId, initialMember, selectAlias, resetForNew]);

  useEffect(() => {
    if (!open) return;
    setDeleteConfirmId(null);
    setSavedMsg("");
    const controller = new AbortController();
    void loadAliases(true, controller.signal);
    return () => controller.abort();
  }, [open, loadAliases]);

  const parsedMembers = useMemo(() => parseMembersText(membersText), [membersText]);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    if (!name.trim()) {
      setError("请填写设备别名。");
      return;
    }
    if (parsedMembers.length === 0) {
      setError("请至少填写一个关联的用户或 IP 地址。");
      return;
    }
    setSaving(true);
    setError("");
    setSavedMsg("");
    try {
      const res = await fetch("/api/aliases", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "alias",
          alias: {
            id: editId,
            name: name.trim(),
            group: group.trim(),
            icon,
            members: parsedMembers,
          },
        }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || "保存设备别名失败。");
      const saved = body?.alias as DeviceAlias | undefined;
      await loadAliases(false);
      if (saved) selectAlias(saved);
      setSavedMsg("别名已保存，流量报表将自动合并统计。");
      onSaved();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "保存失败。");
    } finally {
      setSaving(false);
    }
  }

  async function handleDelete(id: string) {
    setError("");
    setSavedMsg("");
    try {
      const res = await fetch(`/api/aliases?id=${encodeURIComponent(id)}`, { method: "DELETE" });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.error || "删除别名失败。");
      setDeleteConfirmId(null);
      setAliases(prev => prev.filter(item => item.id !== id));
      if (editId === id) resetForNew();
      setSavedMsg("设备别名已删除。");
      onSaved();
    } catch (err) {
      setError(err instanceof Error && err.message ? err.message : "删除失败。");
    }
  }

  if (!open) return null;

  return (
    <Modal labelledBy="aliases-modal-title" onDismiss={onClose}>
      <div className="panel modal-card aliases-modal">
        <div className="modal-head">
          <div>
            <h2 id="aliases-modal-title" tabIndex={-1} data-initial-focus>设备别名与多 IP 合并</h2>
            <p className="panel-sub">
              为局域网设备命名、分组，并将同一设备的多个 IP 或认证用户名合并为同一逻辑主体统计。
            </p>
          </div>
          <button type="button" className="icon-btn" aria-label="关闭弹窗" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {(error || savedMsg) && (
          <div className={`notice ${savedMsg && !error ? "success" : ""}`} role="status">
            {savedMsg && !error ? <Check size={17} /> : <CircleAlert size={17} />}
            <span>{error || savedMsg}</span>
          </div>
        )}

        <div className="aliases-body">
          <div className="aliases-list-pane">
            <div className="aliases-pane-head">
              <strong>已有设备 ({aliases.length})</strong>
              <button
                type="button"
                className="action small-btn"
                onClick={() => resetForNew()}
              >
                <Plus size={14} />
                <span>新建</span>
              </button>
            </div>

            {loading ? (
              <p className="empty compact">加载中…</p>
            ) : aliases.length === 0 ? (
              <p className="empty compact">暂未设置设备别名，可在右侧创建。</p>
            ) : (
              <div className="alias-list">
                {aliases.map(item => (
                  <div
                    key={item.id}
                    className={`alias-list-item ${editId === item.id ? "active" : ""}`}
                  >
                    <button
                      type="button"
                      className="alias-select-btn"
                      onClick={() => selectAlias(item)}
                    >
                      <span className="alias-icon-badge">
                        <AliasIcon icon={item.icon} size={16} />
                      </span>
                      <span className="alias-item-text">
                        <strong>
                          {item.name}
                          {item.group && <span className="pill subtle">{item.group}</span>}
                        </strong>
                        <small>{item.members.join(" · ")}</small>
                      </span>
                    </button>

                    {deleteConfirmId === item.id ? (
                      <div className="kill-confirm">
                        <button
                          type="button"
                          className="kill-btn danger"
                          onClick={() => void handleDelete(item.id)}
                        >
                          删除
                        </button>
                        <button
                          type="button"
                          className="kill-cancel"
                          aria-label="取消删除"
                          onClick={() => setDeleteConfirmId(null)}
                        >
                          <X size={12} />
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="icon-btn danger"
                        aria-label={`删除别名 ${item.name}`}
                        onClick={() => setDeleteConfirmId(item.id)}
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <form className="aliases-form-pane" onSubmit={handleSubmit}>
            <div className="aliases-pane-head">
              <strong>{editId ? "编辑设备别名" : "创建新设备别名"}</strong>
            </div>

            <label className="form-field">
              <span>设备别名</span>
              <input
                required
                maxLength={100}
                placeholder="例如：MacBook Pro (主力机)"
                value={name}
                onChange={event => setName(event.target.value)}
              />
            </label>

            <div className="form-field">
              <label htmlFor="alias-group">设备分组</label>
              <input
                id="alias-group"
                maxLength={64}
                placeholder="选择下方标签或输入自定义分组"
                value={group}
                onChange={event => setGroup(event.target.value)}
              />
              <div className="chip-row">
                {GROUP_CHIPS.map(chip => (
                  <button
                    key={chip}
                    type="button"
                    className={`chip-btn ${group === chip ? "active" : ""}`}
                    aria-pressed={group === chip}
                    onClick={() => setGroup(group === chip ? "" : chip)}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>

            <div className="form-field">
              <span>设备图标</span>
              <div className="icon-picker">
                {ICONS.map(item => {
                  const Icon = item.icon;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      className={`icon-choice ${icon === item.id ? "active" : ""}`}
                      aria-pressed={icon === item.id}
                      onClick={() => setIcon(item.id)}
                    >
                      <Icon size={16} />
                      <span>{item.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>

            <label className="form-field">
              <span>关联成员（IP 或认证用户名，支持逗号或换行分隔）</span>
              <textarea
                rows={4}
                required
                placeholder={"192.168.1.101\nfe80::1\nEthan"}
                value={membersText}
                onChange={event => setMembersText(event.target.value)}
              />
            </label>

            {parsedMembers.length > 0 && (
              <div className="member-preview">
                <small>将合并 {parsedMembers.length} 个成员：</small>
                <div className="chip-row">
                  {parsedMembers.slice(0, 12).map(member => (
                    <span key={member} className="pill subtle">
                      {member}
                    </span>
                  ))}
                  {parsedMembers.length > 12 && (
                    <span className="pill subtle">+{parsedMembers.length - 12}</span>
                  )}
                </div>
              </div>
            )}

            <div className="modal-foot">
              <button type="button" className="action" onClick={onClose}>
                关闭
              </button>
              <Button type="submit" className="primary" isDisabled={saving}>
                {saving ? "保存中…" : editId ? "更新别名" : "创建别名"}
              </Button>
            </div>
          </form>
        </div>
      </div>
    </Modal>
  );
}
