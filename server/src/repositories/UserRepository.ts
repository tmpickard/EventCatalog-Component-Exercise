import type { UserRecord } from '../types/user.js';

export interface NewUserRecord extends Omit<UserRecord, 'createdAt'> {
  createdAt?: string;
}

export interface UserRepository {
  create(user: NewUserRecord): Promise<UserRecord>;
  findById(id: string): Promise<UserRecord | undefined>;
  findByEmail(normalizedEmail: string): Promise<UserRecord | undefined>;
}

export class DuplicateEmailError extends Error {
  constructor() {
    super('Email address is already registered.');
    this.name = 'DuplicateEmailError';
  }
}
