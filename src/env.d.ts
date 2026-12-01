/// <reference types="astro/client" />

declare namespace App {
  interface Locals {
    /** Signed-in user in 'auth0' or 'google' mode; set by src/middleware.ts. */
    user?: {
      email: string;
      name: string | null;
      picture: string | null;
      userId: string;
      isOwner: boolean;
    };
  }
}
