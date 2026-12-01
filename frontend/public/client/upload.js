(() => {
  function positiveInteger(value) {
    const number = Number(value);
    return Number.isSafeInteger(number) && number > 0 ? number : Infinity;
  }

  function fileMatches(file, accept) {
    const name = file.name.toLowerCase();
    const mime = file.type.toLowerCase();
    return !accept.length || accept.some(type => {
      if (type.startsWith('.')) return name.endsWith(type);
      if (type.endsWith('/*')) return mime.startsWith(type.slice(0, -1));
      return mime === type;
    });
  }

  function validate(input, files) {
    const countLimit = input.multiple ? positiveInteger(input.dataset.forms4webMaxFiles) : 1;
    const sizeLimit = positiveInteger(input.dataset.forms4webMaxFileBytes);
    const accept = input.accept.toLowerCase().split(',').map(type => type.trim()).filter(Boolean);
    if (files.length > countLimit) return countLimit === 1 ? 'Choose only one file.' : 'Choose up to ' + countLimit + ' files.';
    for (const file of files) {
      if (file.size > sizeLimit) return file.name + ' exceeds the file size limit (' + (sizeLimit / 1000000) + ' MB).';
      if (!fileMatches(file, accept)) return file.name + ' has an unsupported file type.';
    }
    return '';
  }

  function canSetFileList() {
    try {
      const probe = document.createElement('input');
      probe.type = 'file';
      probe.files = new DataTransfer().files;
      return true;
    } catch {
      return false;
    }
  }

  const inputSelector = 'input[type="file"][data-forms4web-upload]';
  const inputs = document.querySelectorAll(inputSelector);
  if (!inputs.length) return;
  const canManage = canSetFileList();

  function enhance(input) {
    if (!input.name || !input.form || input.hasAttribute('data-forms4web-enhanced')) return;
    input.setAttribute('data-forms4web-enhanced', '');
    const region = document.createElement('div');
    region.setAttribute('data-forms4web-upload-status', '');
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    region.append(status);
    (input.closest('label') || input).after(region);

    if (!canManage) {
      input.addEventListener('change', () => {
        const error = validate(input, input.files);
        input.setCustomValidity(error);
        status.textContent = error;
      });
      input.form.addEventListener('reset', event => setTimeout(() => {
        if (event.defaultPrevented) return;
        input.setCustomValidity('');
        status.textContent = '';
      }, 0));
      return;
    }

    const wrapper = input.closest('[data-forms4web-upload-zone]');
    const zone = wrapper?.querySelectorAll(inputSelector).length === 1 ? wrapper : region;
    const hint = document.createElement('p');
    hint.textContent = input.dataset.forms4webDropLabel || 'You can also drop files here.';
    const list = document.createElement('ul');
    list.setAttribute('aria-label', 'Selected files');
    region.prepend(hint, list);
    let selected = [...input.files];
    let notifying = false;

    function render() {
      list.replaceChildren();
      list.hidden = !selected.length;
      selected.forEach((file, index) => {
        const item = document.createElement('li');
        item.textContent = file.name;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = 'Remove';
        remove.setAttribute('aria-label', 'Remove ' + file.name);
        remove.addEventListener('click', () => {
          if (input.matches(':disabled')) return;
          select(selected.filter((_, position) => position !== index), true);
          input.focus();
        });
        item.append(remove);
        list.append(item);
      });
    }

    function select(next, notify = false) {
      const error = validate(input, next);
      if (!error) selected = next;
      const transfer = new DataTransfer();
      selected.forEach(file => transfer.items.add(file));
      input.files = transfer.files;
      render();
      status.textContent = error || (selected.length ? selected.length + ' selected.' : 'No files selected.');
      if (!error && notify) {
        notifying = true;
        try { input.dispatchEvent(new Event('change', { bubbles: true })); }
        finally { notifying = false; }
      }
    }

    function choose(files, notify) {
      if (input.multiple) select([...selected, ...files], notify);
      else select([...files], notify);
    }

    function fileDrag(event) {
      return Array.from(event.dataTransfer?.types || []).includes('Files');
    }

    input.addEventListener('change', () => {
      if (!notifying) choose(input.files, false);
    }, true);
    zone.addEventListener('dragover', event => {
      if (!fileDrag(event)) return;
      event.preventDefault();
      if (!input.matches(':disabled')) zone.setAttribute('data-forms4web-dragging', '');
    });
    zone.addEventListener('dragleave', event => {
      if (!zone.contains(event.relatedTarget)) zone.removeAttribute('data-forms4web-dragging');
    });
    zone.addEventListener('drop', event => {
      if (!fileDrag(event)) return;
      event.preventDefault();
      zone.removeAttribute('data-forms4web-dragging');
      if (!input.matches(':disabled') && event.dataTransfer.files.length) choose(event.dataTransfer.files, true);
    });
    input.form.addEventListener('reset', event => setTimeout(() => {
      if (event.defaultPrevented) return;
      selected = [...input.files];
      render();
      status.textContent = '';
    }, 0));
    render();
  }

  inputs.forEach(enhance);
})();
