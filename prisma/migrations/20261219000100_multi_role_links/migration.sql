ALTER TABLE public.join_links ADD COLUMN extra_roles public."TenantRole"[] NOT NULL DEFAULT ARRAY[]::public."TenantRole"[],
 ADD CONSTRAINT join_extra_roles_valid CHECK (cardinality(extra_roles) <= 3 AND array_position(extra_roles, role) IS NULL AND array_position(extra_roles, NULL) IS NULL AND NOT ('STUDENT' = ANY(extra_roles)));

ALTER TABLE public.class_enrollments ADD COLUMN finance_exempt boolean NOT NULL DEFAULT false,
 ADD COLUMN prior_access_until timestamptz(6), ADD COLUMN prior_grace_until timestamptz(6);

CREATE FUNCTION public.end_finance_exemption() RETURNS trigger LANGUAGE plpgsql SET search_path = '' AS $$
BEGIN
 IF OLD.role = 'FINANCE_OFFICER' AND OLD.status = 'ACTIVE' THEN
   IF TG_OP = 'UPDATE' THEN
     IF NEW.role = OLD.role AND NEW.status = OLD.status AND NEW.profile_id = OLD.profile_id AND NEW.tenant_id = OLD.tenant_id THEN RETURN NEW; END IF;
   END IF;
   UPDATE public.class_enrollments e SET finance_exempt=false,
     access_until=prior_access_until, grace_until=prior_grace_until,
     prior_access_until=NULL, prior_grace_until=NULL,
     status=CASE WHEN c.payment_required AND e.status='ACTIVE' AND (prior_access_until IS NULL OR prior_access_until <= now()) AND (prior_grace_until IS NULL OR prior_grace_until <= now()) THEN 'PENDING_PAYMENT' ELSE e.status END,
     status_changed_at=now()
   FROM public.classes c WHERE c.id=e.class_id AND e.tenant_id=OLD.tenant_id AND e.student_profile_id=OLD.profile_id AND e.finance_exempt AND e.status <> 'ENDED';
 END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER membership_end_finance AFTER DELETE OR UPDATE ON public.memberships FOR EACH ROW EXECUTE FUNCTION public.end_finance_exemption();
