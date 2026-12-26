import { Component } from '@angular/core';
import { RouterLink, RouterOutlet } from '@angular/router';
// Original Akspira shell: deep-teal sidebar, warm accent. Not AiSensy layout/branding.
@Component({ selector: 'app-root', standalone: true, imports: [RouterLink, RouterOutlet],
  template: `<div class="shell"><aside>
    <h1>Akspira<span>WhatsApp</span></h1>
    <a routerLink="/">Dashboard</a><a routerLink="/inbox">Inbox</a><a routerLink="/contacts">Contacts</a>
    <a routerLink="/flows">Flows</a><a routerLink="/templates">Templates</a>
    <a routerLink="/campaigns">Campaigns</a><a routerLink="/settings">Settings</a>
    <p class="plan">Growth plan · KYC pending</p></aside>
    <main><router-outlet /></main></div>`,
  styles: [`.shell{display:flex;min-height:100vh;font-family:system-ui}aside{width:220px;background:#0b3b39;color:#e8f5f2;padding:20px;display:flex;flex-direction:column;gap:10px}aside a{color:#cfe8e2;text-decoration:none}h1 span{display:block;font-size:14px;color:#f2b544}main{flex:1;padding:24px;background:#f7f5ef}.plan{margin-top:auto;font-size:12px;opacity:.8}`]})
export class AppComponent {}
