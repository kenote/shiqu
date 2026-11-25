-- 0014：新增「忘记密码」验证码用途（和登录后的改密验证码分开）
alter table auth_codes drop constraint auth_codes_purpose_check;
alter table auth_codes add constraint auth_codes_purpose_check
  check (purpose in ('password', 'email', 'email_old', 'email_new', 'password_reset'));
