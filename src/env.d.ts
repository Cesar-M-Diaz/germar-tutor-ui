/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    /** Usuario con sesión iniciada en modo 'auth0' o 'google'; lo fija src/middleware.ts. */
    user?: {
      email: string;
      name: string | null;
      picture: string | null;
      userId: string;
      isOwner: boolean;
    };
  }
}
