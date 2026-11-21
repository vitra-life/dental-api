ALTER TABLE auth_sessions ADD COLUMN active_membership_id CHAR(36) NULL;
UPDATE auth_sessions s JOIN workspaces w ON w.id = s.active_workspace_id
JOIN clinic_memberships m ON m.id = w.membership_id AND m.clinic_id = w.clinic_id AND m.user_id = s.user_id
JOIN clinics c ON c.id = m.clinic_id
SET s.active_membership_id = m.id WHERE w.is_active AND m.is_active AND c.is_active;
ALTER TABLE clients ADD COLUMN registration_doctor_id CHAR(36) NULL;
UPDATE clients c JOIN workspaces w ON w.id = c.created_by_workspace_id AND w.clinic_id = c.clinic_id
SET c.registration_doctor_id = w.doctor_membership_id;
