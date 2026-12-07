const control = id => document.getElementById(id);
const buttons = ['authorize', 'advance', 'revoke'].map(control);

async function update(action = 'status') {
  buttons.forEach(button => { button.disabled = true; });
  control('error').hidden = true;
  try {
    const request = action === 'status' ? {} : {
      method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{}'
    };
    const response = await fetch('/api/crm-sandbox/' + action, {
      ...request, credentials: 'same-origin', cache: 'no-store', redirect: 'error'
    });
    const state = await response.json();
    if (!response.ok) throw new Error(state.error || 'Could not read sandbox state.');
    control('access').textContent = state.authorized ? 'Read access enabled' : 'Read access off';
    control('authorize').hidden = state.authorized;
    control('authorize').disabled = false;
    control('revoke').hidden = !state.authorized;
    control('revoke').disabled = false;
    control('connect').hidden = !state.authorized;
    control('advance').disabled = !state.authorized || state.day === 2;
    control('day').textContent = state.day === 2 ? 'Day two' : 'Day one';
    if (state.day === 2) {
      control('changes').textContent = 'Northwind renewal is now in Negotiation at $51,000. Vantage rollout replaced Harborline pilot. Run your saved connection again to see these changes.';
    }
  } catch (error) {
    control('connect').hidden = true;
    control('error').textContent = error.message + ' Reload this page to check access.';
    control('error').hidden = false;
  }
}
buttons.forEach(button => button.addEventListener('click', () => update(button.id)));
update();
