import { Injectable } from '@angular/core';
// TODO: HttpClient + JWT interceptor + X-Project-Id for Owner. Base URL from environment.
@Injectable({ providedIn: 'root' })
export class ApiService { readonly baseUrl = 'http://localhost:5080'; }
