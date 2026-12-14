import type { UserRecord } from '../types/user.js';
import type { NewUserRecord, UserRepository } from './UserRepository.js';
import { DuplicateEmailError } from './UserRepository.js';

export class MemoryUserRepository implements UserRepository {
  private readonly usersById = new Map<string, UserRecord>();

  async create(user: NewUserRecord): Promise<UserRecord> {
    const normalizedEmail = user.email.trim().toLowerCase();
    if ([...this.usersById.values()].some((record) => record.email === normalizedEmail)) {
      throw new DuplicateEmailError();
    }

    const record = {
      ...user,
      email: normalizedEmail,
      createdAt: user.createdAt ?? new Date().toISOString(),
    };
    this.usersById.set(record.id, record);
    return { ...record };
  }

  async findById(id: string): Promise<UserRecord | undefined> {
    const user = this.usersById.get(id);
    return user === undefined ? undefined : { ...user };
  }

  async findByEmail(normalizedEmail: string): Promise<UserRecord | undefined> {
    const email = normalizedEmail.trim().toLowerCase();
    const user = [...this.usersById.values()].find((record) => record.email === email);
    return user === undefined ? undefined : { ...user };
  }
}
