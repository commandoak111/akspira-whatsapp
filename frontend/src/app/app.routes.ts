import { Routes } from '@angular/router';
import { DashboardComponent } from './features/dashboard/dashboard.component';
import { InboxComponent } from './features/inbox/inbox.component';
import { ContactsComponent } from './features/contacts/contacts.component';
import { FlowsComponent } from './features/flows/flows.component';
import { TemplatesComponent } from './features/templates/templates.component';
import { CampaignsComponent } from './features/campaigns/campaigns.component';
import { SettingsComponent } from './features/settings/settings.component';
// TODO: authGuard on all routes except /login (core/auth.guard.ts stub)
export const routes: Routes = [
  { path: '', component: DashboardComponent },
  { path: 'inbox', component: InboxComponent },
  { path: 'contacts', component: ContactsComponent },
  { path: 'flows', component: FlowsComponent },
  { path: 'templates', component: TemplatesComponent },
  { path: 'campaigns', component: CampaignsComponent },
  { path: 'settings', component: SettingsComponent },
];
