import { and, eq } from "drizzle-orm";
import { webProfileSchema, type WebProfile } from "@bb/domain";
import type { DbConnection } from "../connection.js";
import { webConnectionProfiles } from "../schema.js";
export function getWebConnectionProfile(db: DbConnection, profileId: string): WebProfile | null {
 const row=db.select().from(webConnectionProfiles).where(eq(webConnectionProfiles.id,profileId)).get();
 return row ? webProfileSchema.parse(row.record) : null;
}
export function listWebConnectionProfiles(db: DbConnection, hostId: string): WebProfile[] {
 return db.select().from(webConnectionProfiles).where(eq(webConnectionProfiles.hostId,hostId)).orderBy(webConnectionProfiles.createdAt,webConnectionProfiles.id).all().map(row=>webProfileSchema.parse(row.record));
}
export function saveWebConnectionProfile(db: DbConnection, profile: WebProfile, expectedRevision: number | null): boolean {
 const value=webProfileSchema.parse(profile);
 if(expectedRevision===null){
  db.insert(webConnectionProfiles).values({id:value.id,hostId:value.hostId,revision:value.revision,createdAt:value.createdAt,record:value}).run();
  return true;
 }
 return db.update(webConnectionProfiles).set({revision:value.revision,record:value}).where(and(eq(webConnectionProfiles.id,value.id),eq(webConnectionProfiles.hostId,value.hostId),eq(webConnectionProfiles.revision,expectedRevision))).run().changes===1;
}
