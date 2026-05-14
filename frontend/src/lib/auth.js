import { supabase } from './supabaseClient';

const SESSION_STORAGE_KEY = 'scm-session';

const readPersistedSession = () => {
  try {
    if (typeof window === 'undefined') {
      return null;
    }

    const storedUser = window.localStorage.getItem(SESSION_STORAGE_KEY);
    return storedUser ? JSON.parse(storedUser) : null;
  } catch (error) {
    void error;
    return null;
  }
};

const mapUser = (user, preferredRole, persistedUser) => {
  if (!user) {
    return null;
  }

  const persistedRole = persistedUser?.id === user.id ? persistedUser.role : null;
  const resolvedRole =
    user.user_metadata?.role ||
    user.app_metadata?.role ||
    persistedRole ||
    preferredRole ||
    'supplier';

  return {
    id: user.id,
    email: user.email,
    fullName: user.user_metadata?.full_name || user.user_metadata?.fullName || '',
    role: resolvedRole,
  };
};

const persistSession = (user) => {
  if (typeof window === 'undefined') {
    return;
  }

  if (!user) {
    window.localStorage.removeItem(SESSION_STORAGE_KEY);
    return;
  }

  window.localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user));
};

export const getSession = () => {
  return readPersistedSession();
};

export const hydrateSession = async () => {
  try {
    const persistedUser = readPersistedSession();
    const {
      data: { session },
      error,
    } = await supabase.auth.getSession();

    if (error) {
      throw error;
    }

    const user = mapUser(session?.user || null, persistedUser?.role, persistedUser);
    persistSession(user);
    return user;
  } catch (error) {
    persistSession(null);
    return null;
  }
};

export const onSessionChange = (callback) =>
  supabase.auth.onAuthStateChange((_event, session) => {
    const persistedUser = readPersistedSession();
    const user = mapUser(session?.user || null, persistedUser?.role, persistedUser);
    persistSession(user);
    callback(user);
  });

export const signIn = async (email, password, preferredRole) => {
  try {
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) throw error;
    const user = mapUser(data.user, preferredRole);
    persistSession(user);
    return { user, session: data.session, error: null };
  } catch (error) {
    return { user: null, session: null, error: error.message };
  }
};

export const signUp = async (email, password, userData = {}) => {
  try {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: userData,
        emailRedirectTo: typeof window !== 'undefined' ? window.location.origin : undefined,
      },
    });

    if (error) throw error;
    const user = mapUser(data.user);
    persistSession(user);
    return { user, session: data.session, error: null };
  } catch (error) {
    return { user: null, session: null, error: error.message };
  }
};

export const signOut = async () => {
  try {
    const { error } = await supabase.auth.signOut();
    if (error) throw error;
    persistSession(null);
    return { error: null };
  } catch (error) {
    return { error: error.message };
  }
};
