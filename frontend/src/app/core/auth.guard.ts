import { CanActivateFn } from '@angular/router';
// Stub: check JWT in memory/session, redirect /login. Roles: Owner/Admin/Agent/Viewer.
export const authGuard: CanActivateFn = () => true;
