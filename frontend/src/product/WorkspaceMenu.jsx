import { Menu } from '@base-ui/react/menu';
import { Building2, Check, ChevronDown, Plus, Trash2 } from 'lucide-react';
import { useCallback, useState } from 'react';

export default function WorkspaceMenu({ workspace, workspaces, collapsed, busy, onSwitch, onAdd, onDelete }) {
  const [portalContainer, setPortalContainer] = useState();
  const findPortalContainer = useCallback(trigger => {
    if (trigger) setPortalContainer(trigger.closest('dialog, .product-shell') ?? undefined);
  }, []);

  return (
    <div className="product-workspace-picker">
      <Menu.Root modal={false}>
        <Menu.Trigger ref={findPortalContainer} className="app-select-trigger" disabled={busy}
          aria-label={`Workspace: ${workspace.name}`} title={collapsed ? workspace.name : undefined}>
          {collapsed ? <Building2 size={18} aria-hidden="true" /> : <>
            <span className="app-select-value">{workspace.name}</span>
            <ChevronDown className="app-select-chevron" size={16} aria-hidden="true" />
          </>}
        </Menu.Trigger>
        <Menu.Portal container={portalContainer}>
          <Menu.Positioner className="app-select-positioner" positionMethod="fixed" sideOffset={5} align="start">
            <Menu.Popup className="app-select-popup workspace-picker-menu">
              <Menu.RadioGroup value={workspace.id} onValueChange={onSwitch}>
                {workspaces.map(({ id, name }) => (
                  <Menu.RadioItem key={id} value={id} className="app-select-option" closeOnClick>
                    <span>{name}</span>
                    <Menu.RadioItemIndicator aria-hidden="true"><Check size={15} /></Menu.RadioItemIndicator>
                  </Menu.RadioItem>
                ))}
              </Menu.RadioGroup>
              <Menu.Separator className="workspace-picker-separator" />
              <Menu.Item className="app-select-option" onClick={onAdd}>
                <span>Create workspace</span><Plus size={15} aria-hidden="true" />
              </Menu.Item>
              {workspace.role === 'owner' && <Menu.Item className="app-select-option workspace-picker-delete" onClick={onDelete}>
                <span>Delete workspace</span><Trash2 size={15} aria-hidden="true" />
              </Menu.Item>}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}
