import '@ui-sdk/web/button';
import '@ui-sdk/web/select';
import '@ui-sdk/web/listbox';
import '@ui-sdk/web/checkbox';
import '@ui-sdk/web/meter';
import '@ui-sdk/web/timeline';
import '@ui-sdk/web/tree';
import {createAgent} from '@ui-sdk/web/agent';

import {elementOf} from '@ui-sdk/web/observe';

window.workspaceElementOf = elementOf;
window.workspaceBridge = createAgent();
