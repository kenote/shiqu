-- 0016：私密文件夹短密码改用邮箱验证码
alter table auth_codes drop constraint auth_codes_purpose_check;
alter table auth_codes add constraint auth_codes_purpose_check
  check (purpose in ('password', 'email', 'email_old', 'email_new', 'password_reset', 'private_password'));
