import { Select } from '@base-ui/react/select';
import { Check, ChevronDown } from 'lucide-react';
import { useCallback, useState } from 'react';

export default function SelectField({
  options, value, defaultValue = options[0]?.value, onValueChange, name, required, disabled,
  icon, ...triggerProps
}) {
  const [portalContainer, setPortalContainer] = useState();

  const findPortalContainer = useCallback(trigger => {
    if (trigger) setPortalContainer(trigger.closest('dialog, .product-shell') ?? undefined);
  }, []);

  return (
    <Select.Root items={options} value={value} defaultValue={defaultValue} onValueChange={onValueChange}
      name={name} required={required} disabled={disabled} modal={false}>
      <Select.Trigger ref={findPortalContainer} className="app-select-trigger" {...triggerProps}>
        {icon ?? <>
          <Select.Value className="app-select-value">{selected => options.find(option => option.value === selected)?.label}</Select.Value>
          <ChevronDown className="app-select-chevron" size={16} aria-hidden="true" />
        </>}
      </Select.Trigger>
      <Select.Portal container={portalContainer}>
        <Select.Positioner className="app-select-positioner" positionMethod="fixed" sideOffset={5} align="start" alignItemWithTrigger={false}>
          <Select.Popup className="app-select-popup">
            <Select.List>
              {options.map(option => (
                <Select.Item className="app-select-option" key={option.value} value={option.value} disabled={option.disabled}>
                  <Select.ItemText>{option.label}</Select.ItemText>
                  <Select.ItemIndicator aria-hidden="true"><Check size={15} /></Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
